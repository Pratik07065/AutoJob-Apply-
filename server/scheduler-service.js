/**
 * Scheduler Service — manages Windows Task Scheduler jobs per profile.
 *
 * For the "default" profile, uses the exact task names created by setup-schedule.ps1
 * (NaukriProfileRefresh, NaukriAutoApply, WellfoundAutoApply) so CLI-registered
 * and UI-registered tasks stay 100% unified.
 * For additional profiles, scopes task names as AutoApply_<profileId>_<taskKey>.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ROOT_DIR } = require('./profile-store');

const TASK_DEFINITIONS = [
  {
    key: 'NaukriProfileRefresh',
    title: 'Naukri Profile Refresh',
    cadence: 'Every 1 hour (at logon)',
    scriptArgs: 'naukri-profile-refresh.js',
    description: 'Hourly Naukri profile refresh (headline dot cycle + daily resume re-upload). Runs hidden.',
  },
  {
    key: 'NaukriAutoApply',
    title: 'Naukri Auto-Apply',
    cadence: 'Hourly (09:00–23:00, 10/run, 20/day cap)',
    scriptArgs: 'auto-apply-runner.js naukri --live --scheduled',
    description: 'Hourly Naukri auto-apply. 10 per run, 20/day cap, 09:00-23:00 only. Runs hidden.',
  },
  {
    key: 'WellfoundAutoApply',
    title: 'Wellfound Auto-Apply',
    cadence: 'Hourly (09:00–23:00, 10/run, 50/day cap)',
    scriptArgs: 'auto-apply-runner.js wellfound --live --scheduled',
    description: 'Hourly Wellfound auto-apply. 10 per run, 50/day cap, 09:00-23:00 only. Runs hidden.',
  },
];

const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

function taskNameFor(profile, key) {
  return profile.isDefault ? key : `AutoApply_${profile.id}_${key}`;
}

function runPowerShell(psScript) {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('Windows Task Scheduler is only supported on Windows'));
  }
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { timeout: 25000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          return reject(new Error((stderr || stdout || err.message).trim()));
        }
        resolve(stdout.trim());
      }
    );
  });
}

async function getScheduleStatus(profile) {
  if (process.platform !== 'win32') {
    return { supported: false, reason: 'Windows Task Scheduler requires Windows.', tasks: [] };
  }

  const queries = TASK_DEFINITIONS.map((def) => {
    const taskName = taskNameFor(profile, def.key);
    return `
      $t = Get-ScheduledTask -TaskName ${psQuote(taskName)} -ErrorAction SilentlyContinue
      if (-not $t) {
        [PSCustomObject]@{
          key = ${psQuote(def.key)}
          taskName = ${psQuote(taskName)}
          registered = $false
          state = 'NotRegistered'
          interval = ''
          nextRunTime = ''
          lastRunTime = ''
          lastResult = $null
        }
      } else {
        $i = Get-ScheduledTaskInfo -TaskName ${psQuote(taskName)} -ErrorAction SilentlyContinue
        $interval = ''
        if ($t.Triggers -and $t.Triggers[0].Repetition) { $interval = [string]$t.Triggers[0].Repetition.Interval }
        [PSCustomObject]@{
          key = ${psQuote(def.key)}
          taskName = ${psQuote(taskName)}
          registered = $true
          state = [string]$t.State
          interval = $interval
          nextRunTime = if ($i -and $i.NextRunTime) { $i.NextRunTime.ToString('o') } else { '' }
          lastRunTime = if ($i -and $i.LastRunTime -and $i.LastRunTime.Year -gt 1999) { $i.LastRunTime.ToString('o') } else { '' }
          lastResult = if ($i) { [int]$i.LastTaskResult } else { $null }
        }
      }
    `;
  }).join('\n');

  const ps = `$ErrorActionPreference = 'SilentlyContinue'\n@(\n${queries}\n) | ConvertTo-Json -Compress`;
  const raw = await runPowerShell(ps);
  const parsed = raw ? JSON.parse(raw) : [];
  const items = Array.isArray(parsed) ? parsed : [parsed];

  const tasks = TASK_DEFINITIONS.map((def) => {
    const hit = items.find((x) => x.key === def.key) || {};
    return {
      ...def,
      taskName: taskNameFor(profile, def.key),
      registered: Boolean(hit.registered),
      state: hit.state || 'NotRegistered',
      interval: hit.interval || '',
      nextRunTime: hit.nextRunTime || '',
      lastRunTime: hit.lastRunTime || '',
      lastResult: hit.lastResult ?? null,
    };
  });

  return { supported: true, tasks };
}

async function registerTasks(profile, keys = null) {
  const vbsPath = path.join(ROOT_DIR, 'run-hidden.vbs');
  if (!fs.existsSync(vbsPath)) {
    throw new Error('run-hidden.vbs not found in project root');
  }

  const selected = keys && keys.length
    ? TASK_DEFINITIONS.filter((d) => keys.includes(d.key))
    : TASK_DEFINITIONS;

  const blocks = selected.map((def) => {
    const taskName = taskNameFor(profile, def.key);
    const argStr = profile.isDefault
      ? `"${vbsPath}" "${def.scriptArgs}"`
      : `"${vbsPath}" "${def.scriptArgs}" "${profile.envFile}" "${profile.dataDir}"`;

    return `
      try { Unregister-ScheduledTask -TaskName ${psQuote(taskName)} -Confirm:$false -ErrorAction SilentlyContinue | Out-Null } catch {}
      $action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument ${psQuote(argStr)} -WorkingDirectory ${psQuote(ROOT_DIR)}
      $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
      $trigger.Repetition = New-CimInstance -ClassName MSFT_TaskRepetitionPattern -Namespace Root/Microsoft/Windows/TaskScheduler -ClientOnly -Property @{ Interval = 'PT1H'; StopAtDurationEnd = $false }
      $trigger.Delay = 'PT2M'
      $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 5)
      Register-ScheduledTask -TaskName ${psQuote(taskName)} -Action $action -Trigger $trigger -Settings $settings -Description ${psQuote(def.description)} -RunLevel Limited -ErrorAction Stop | Out-Null
    `;
  }).join('\n');

  const ps = `$ErrorActionPreference = 'Stop'\n${blocks}\n"OK"`;
  await runPowerShell(ps);
  return getScheduleStatus(profile);
}

async function removeTasks(profile, keys = null) {
  const selected = keys && keys.length
    ? TASK_DEFINITIONS.filter((d) => keys.includes(d.key))
    : TASK_DEFINITIONS;
  const blocks = selected
    .map((def) => `Unregister-ScheduledTask -TaskName ${psQuote(taskNameFor(profile, def.key))} -Confirm:$false -ErrorAction SilentlyContinue`)
    .join('\n');
  await runPowerShell(blocks);
  return getScheduleStatus(profile);
}

async function setTaskEnabled(profile, key, enabled) {
  const def = TASK_DEFINITIONS.find((d) => d.key === key);
  if (!def) throw new Error(`Unknown scheduled task key: "${key}"`);
  const taskName = taskNameFor(profile, def.key);
  const cmd = enabled ? 'Enable-ScheduledTask' : 'Disable-ScheduledTask';
  await runPowerShell(`$ErrorActionPreference = 'Stop'; ${cmd} -TaskName ${psQuote(taskName)} -ErrorAction Stop | Out-Null`);
  return getScheduleStatus(profile);
}

async function runTaskNow(profile, key) {
  const def = TASK_DEFINITIONS.find((d) => d.key === key);
  if (!def) throw new Error(`Unknown scheduled task key: "${key}"`);
  const taskName = taskNameFor(profile, def.key);
  await runPowerShell(`$ErrorActionPreference = 'Stop'; Start-ScheduledTask -TaskName ${psQuote(taskName)} -ErrorAction Stop`);
  return getScheduleStatus(profile);
}

module.exports = {
  TASK_DEFINITIONS,
  taskNameFor,
  getScheduleStatus,
  registerTasks,
  removeTasks,
  setTaskEnabled,
  runTaskNow,
};
