/**
 * Profile Lock Diagnostics & Cleanup — detects whether a Chrome profile folder is
 * genuinely held by a live Chrome process (e.g., Windows Task Scheduler job) or
 * merely has a stale lockfile from a crash, and can cleanly unlock it on request.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

function hasLockFile(profileDir) {
  return (
    fs.existsSync(path.join(profileDir, 'lockfile')) ||
    fs.existsSync(path.join(profileDir, 'SingletonLock'))
  );
}

function removeStaleLockFiles(profileDir) {
  for (const name of ['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    const p = path.join(profileDir, name);
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch (e) {}
    }
  }
}

function findChromePidsForDir(profileDir) {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const normalized = path.resolve(profileDir);
  const ps = `
    $dir = ${psQuote(normalized)}
    $list = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction Stop |
      Where-Object { $_.CommandLine -like "*$dir*" } |
      ForEach-Object { [int]$_.ProcessId })
    $list | ConvertTo-Json -Compress
  `;
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { timeout: 6000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null); // unknown (e.g., CIM restricted)
        try {
          const parsed = stdout.trim() ? JSON.parse(stdout.trim()) : [];
          const pids = Array.isArray(parsed) ? parsed : [parsed];
          resolve(pids.filter((n) => Number.isInteger(n) && n > 0));
        } catch (e) {
          resolve(null);
        }
      }
    );
  });
}

function findRunnerParentPidsForDir(profileDir) {
  if (process.platform !== 'win32') return Promise.resolve([]);
  const normalized = path.resolve(profileDir);
  const ps = `
    $dir = ${psQuote(normalized)}
    $chromes = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction Stop |
      Where-Object { $_.CommandLine -like "*$dir*" }
    $parentIds = @($chromes | ForEach-Object { [int]$_.ParentProcessId } | Select-Object -Unique)
    $killIds = @()
    foreach ($ppid in $parentIds) {
      $p = Get-CimInstance Win32_Process -Filter "ProcessId=$ppid" -ErrorAction SilentlyContinue
      if ($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -match 'auto-apply-runner|naukri-profile-refresh|cold-email-sender') {
        $killIds += [int]$p.ProcessId
      }
    }
    $killIds | ConvertTo-Json -Compress
  `;
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { timeout: 6000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve([]);
        try {
          const parsed = stdout.trim() ? JSON.parse(stdout.trim()) : [];
          const pids = Array.isArray(parsed) ? parsed : [parsed];
          resolve(pids.filter((n) => Number.isInteger(n) && n > 0));
        } catch (e) {
          resolve([]);
        }
      }
    );
  });
}

async function inspectProfileDirLock(profileDir) {
  if (!profileDir || !fs.existsSync(profileDir)) {
    return { locked: false, pids: [], staleCleaned: false };
  }
  const pids = await findChromePidsForDir(profileDir);
  if (pids === null) {
    // Fallback if process query isn't available: report unlocked unless lockfile fails at launch
    return { locked: false, pids: [], staleCleaned: false };
  }
  if (pids.length === 0) {
    const hadLock = hasLockFile(profileDir);
    if (hadLock) removeStaleLockFiles(profileDir);
    return { locked: false, pids: [], staleCleaned: hadLock };
  }
  return { locked: true, pids, staleCleaned: false };
}

async function forceUnlockProfileDir(profileDir) {
  const [runnerPids, chromePids] = await Promise.all([
    findRunnerParentPidsForDir(profileDir),
    findChromePidsForDir(profileDir),
  ]);
  const allTargets = [...new Set([...(runnerPids || []), ...(Array.isArray(chromePids) ? chromePids : [])])];
  let killed = 0;
  if (allTargets.length > 0 && process.platform === 'win32') {
    await Promise.all(
      allTargets.map(
        (pid) =>
          new Promise((resolve) => {
            execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 4000, windowsHide: true }, (err) => {
              if (!err) killed++;
              resolve();
            });
          })
      )
    );
    await new Promise((r) => setTimeout(r, 400));
  }
  removeStaleLockFiles(profileDir);
  return { killed, unlocked: true };
}

module.exports = {
  hasLockFile,
  removeStaleLockFiles,
  findChromePidsForDir,
  inspectProfileDirLock,
  forceUnlockProfileDir,
};
