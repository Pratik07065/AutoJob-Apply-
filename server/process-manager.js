/**
 * Process Manager — spawns Auto-Apply Node scripts as child processes, enforces
 * Chrome profile mutex locks so two jobs never corrupt the same browser directory,
 * streams live logs over Server-Sent Events (SSE), and terminates cleanly on Windows.
 */
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CHROME_SESSION_DIRS, ROOT_DIR } = require('./profile-store');
const { DEFAULT_CDP_URL, normalizeCdpUrl } = require('../browser-session');
const outreachStore = require('./outreach-store');
const extractor = require('../outreach-extractor');

const MAX_LOG_LINES = 500;
const MAX_HISTORY_RUNS = 30;

const LOCK_MAP = {
  'naukri-refresh': [CHROME_SESSION_DIRS.naukriRefresh],
  naukri: [CHROME_SESSION_DIRS.naukriApply],
  wellfound: [CHROME_SESSION_DIRS.wellfound],
  indeed: [CHROME_SESSION_DIRS.indeed],
  'cold-email': [CHROME_SESSION_DIRS.gmail],
  'linkedin-scan': [CHROME_SESSION_DIRS.linkedin],
  whatsapp: [CHROME_SESSION_DIRS.whatsapp],
  'check-setup': [
    CHROME_SESSION_DIRS.naukriRefresh,
    CHROME_SESSION_DIRS.naukriApply,
    CHROME_SESSION_DIRS.wellfound,
  ],
};

class ProcessManager {
  constructor() {
    this.runs = new Map();
    this.sseClients = new Set();
    this.counter = 0;
  }

  addSseClient(res) {
    this.sseClients.add(res);
    const snapshot = this.listRuns();
    this._sendSse(res, 'snapshot', { runs: snapshot });
    res.on('close', () => this.sseClients.delete(res));
  }

  _sendSse(res, event, payload) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch (e) {
      this.sseClients.delete(res);
    }
  }

  _broadcast(event, payload) {
    for (const client of this.sseClients) {
      this._sendSse(client, event, payload);
    }
  }

  _getLockDirs(kind, mode) {
    if (kind === 'check-setup' && mode === 'quick') return [];
    return LOCK_MAP[kind] || [];
  }

  getLockDirsForKind(kind, mode = 'dry') {
    return this._getLockDirs(kind, mode);
  }

  _findLockConflict(profileId, neededDirs) {
    if (!neededDirs.length) return null;
    for (const run of this.runs.values()) {
      if (run.status !== 'running' || run.profileId !== profileId) continue;
      const overlap = run.lockDirs.find((d) => neededDirs.includes(d));
      if (overlap) return { run, dir: overlap };
    }
    return null;
  }

  _findCdpConflict(kind, cdpUrl) {
    for (const run of this.runs.values()) {
      if (run.status !== 'running' || run.browserMode !== 'external') continue;
      if (run.kind === kind && run.cdpUrl === cdpUrl) return run;
    }
    return null;
  }

  _buildSpec({ kind, mode = 'dry', windowMode = 'hidden', forceCv = false, tasksPath = '' }) {
    const windowArgs =
      windowMode === 'show' ? ['--show'] : windowMode === 'minimize' ? ['--minimize'] : [];

    switch (kind) {
      case 'naukri-refresh': {
        const args = ['naukri-profile-refresh.js'];
        if (mode === 'login') {
          args.push('login');
        } else {
          if (forceCv) args.push('--force-cv');
          args.push(...windowArgs);
        }
        return { label: mode === 'login' ? 'Naukri Login' : 'Naukri Profile Refresh', args };
      }

      case 'naukri':
      case 'wellfound':
      case 'indeed': {
        const title = kind.charAt(0).toUpperCase() + kind.slice(1);
        const args = ['auto-apply-runner.js', kind];
        if (mode === 'login') {
          args.push('login');
        } else {
          if (mode === 'live') args.push('--live');
          args.push(...windowArgs);
        }
        const suffix = mode === 'login' ? 'Login' : mode === 'live' ? 'Live Apply' : 'Dry Run';
        return { label: `${title} ${suffix}`, args };
      }

      case 'cold-email': {
        const args = ['cold-email-sender.js'];
        if (mode === 'login') {
          args.push('login');
        } else {
          if (mode === 'draft') args.push('--draft');
          args.push(...windowArgs);
        }
        const suffix = mode === 'login' ? 'Gmail Login' : mode === 'draft' ? 'Draft Mode' : 'Live Send';
        return { label: `Cold Email (${suffix})`, args, tasksPath };
      }

      case 'linkedin-scan': {
        const args = ['linkedin-post-scanner.js'];
        if (mode === 'login') {
          args.push('login');
        } else {
          args.push(...windowArgs);
        }
        return { label: mode === 'login' ? 'LinkedIn Login' : 'LinkedIn Post Scan', args, tasksPath };
      }

      case 'whatsapp': {
        const args = ['whatsapp-sender.js'];
        if (mode === 'login') {
          args.push('login');
        } else {
          args.push(mode === 'live' ? '--live' : '--draft');
          args.push(...windowArgs);
        }
        const suffix = mode === 'login' ? 'QR Login' : mode === 'live' ? 'Live Send' : 'Draft & Review';
        return { label: `WhatsApp (${suffix})`, args, tasksPath };
      }

      case 'check-setup': {
        const args = ['check-setup.js'];
        if (mode === 'quick') args.push('--quick');
        return { label: mode === 'quick' ? 'Quick Config Check' : 'Full Setup & Session Check', args };
      }

      default:
        throw new Error(`Unsupported automation kind: "${kind}"`);
    }
  }

  startRun({
    profile,
    kind,
    mode = 'dry',
    windowMode = 'hidden',
    forceCv = false,
    tasks = [],
    scanConfig = null,
    outreachPayload = null,
    browserMode = 'internal',
    cdpUrl = DEFAULT_CDP_URL,
  }) {
    const isExternal = (browserMode === 'external' || browserMode === 'cdp') && kind !== 'check-setup';
    const cleanCdpUrl = isExternal ? normalizeCdpUrl(cdpUrl) : '';

    if (isExternal) {
      const cdpConflict = this._findCdpConflict(kind, cleanCdpUrl);
      if (cdpConflict) {
        const err = new Error(`"${cdpConflict.label}" is already running in your external browser (${cleanCdpUrl}).`);
        err.statusCode = 409;
        throw err;
      }
    } else {
      const lockDirs = this._getLockDirs(kind, mode);
      const conflict = this._findLockConflict(profile.id, lockDirs);
      if (conflict) {
        const err = new Error(
          `Cannot start ${kind}: "${conflict.run.label}" is already using ${conflict.dir} for this profile. Stop it first.`
        );
        err.statusCode = 409;
        throw err;
      }
    }

    const lockDirs = isExternal ? [] : this._getLockDirs(kind, mode);

    const runId = `run_${Date.now()}_${++this.counter}`;
    let tasksPath = '';
    let scanConfigPath = '';
    let outreachTasksPath = '';
    if (kind === 'cold-email' && mode !== 'login') {
      if (!Array.isArray(tasks) || tasks.length === 0) {
        throw new Error('Add at least one email recipient and role/JD before starting');
      }
      for (const t of tasks) {
        if (!t.recipient || !String(t.recipient).includes('@')) {
          throw new Error(`Invalid recipient email: "${t.recipient || ''}"`);
        }
        if (!String(t.jd || '').trim()) {
          throw new Error(`Role or Job Description is required for ${t.recipient}`);
        }
      }
      tasksPath = path.join(os.tmpdir(), `aa-tasks-${runId}.json`);
      fs.writeFileSync(tasksPath, JSON.stringify(tasks), 'utf8');
    } else if (kind === 'linkedin-scan' && mode !== 'login') {
      const dailyScan = outreachStore.readDailyCounter(profile.dataDir, 'linkedin-scan');
      if (dailyScan.count >= outreachStore.MAX_DAILY_SCAN) {
        const err = new Error(
          `Daily LinkedIn scan safety cap reached (${dailyScan.count}/${outreachStore.MAX_DAILY_SCAN} contacts today). Try again tomorrow.`
        );
        err.statusCode = 429;
        throw err;
      }
      scanConfigPath = path.join(os.tmpdir(), `aa-scan-${runId}.json`);
      fs.writeFileSync(scanConfigPath, JSON.stringify(scanConfig || {}), 'utf8');
    } else if (kind === 'whatsapp' && mode !== 'login') {
      const payload = outreachPayload && !Array.isArray(outreachPayload)
        ? outreachPayload
        : { contacts: Array.isArray(outreachPayload) ? outreachPayload : tasks };
      const contacts = Array.isArray(payload.contacts) ? payload.contacts : [];
      if (!contacts.length) {
        throw new Error('Select or add at least one contact with a phone number before starting WhatsApp outreach');
      }
      for (const c of contacts) {
        if (!extractor.toWhatsAppPhone(c.waPhone || c.phone)) {
          throw new Error(`Invalid WhatsApp phone number for "${c.name || c.id || 'contact'}"`);
        }
      }
      const clampedLimit = outreachStore.clampDailyWaLimit(payload.dailyLimit);
      if (mode === 'live') {
        const dailyWa = outreachStore.readDailyCounter(profile.dataDir, 'whatsapp');
        if (dailyWa.count >= clampedLimit) {
          const err = new Error(
            `Daily WhatsApp safety cap reached (${dailyWa.count}/${clampedLimit}). Wait until tomorrow or use Draft mode.`
          );
          err.statusCode = 429;
          throw err;
        }
      }
      outreachTasksPath = path.join(os.tmpdir(), `aa-wa-${runId}.json`);
      fs.writeFileSync(outreachTasksPath, JSON.stringify({ ...payload, dailyLimit: clampedLimit }), 'utf8');
    }

    const spec = this._buildSpec({ kind, mode, windowMode, forceCv, tasksPath });
    const childEnv = {
      ...process.env,
      AA_ENV_FILE: profile.envFile,
      AA_DATA_DIR: profile.dataDir,
    };
    if (isExternal) {
      childEnv.AA_BROWSER_MODE = 'cdp';
      childEnv.AA_CDP_URL = cleanCdpUrl;
    } else {
      delete childEnv.AA_BROWSER_MODE;
      delete childEnv.AA_CDP_URL;
    }
    if (tasksPath) childEnv.AA_TASKS_JSON = tasksPath;
    if (scanConfigPath) childEnv.AA_SCAN_CONFIG_JSON = scanConfigPath;
    if (outreachTasksPath) childEnv.AA_OUTREACH_TASKS_JSON = outreachTasksPath;

    const child = spawn(process.execPath, spec.args, {
      cwd: ROOT_DIR,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const run = {
      id: runId,
      profileId: profile.id,
      profileName: profile.displayName,
      kind,
      mode,
      browserMode: isExternal ? 'external' : 'internal',
      cdpUrl: cleanCdpUrl,
      label: isExternal ? `${spec.label} [My Browser]` : spec.label,
      status: 'running',
      pid: child.pid,
      startedAt: new Date().toISOString(),
      endedAt: null,
      exitCode: null,
      lockDirs,
      logs: [],
      _child: child,
      _tasksPath: tasksPath,
      _tempPaths: [tasksPath, scanConfigPath, outreachTasksPath].filter(Boolean),
    };

    this.runs.set(runId, run);
    this._pruneOldRuns();

    const appendLine = (stream, rawLine) => {
      const text = String(rawLine || '').replace(/\r$/, '');
      if (!text) return;
      const entry = { ts: new Date().toISOString(), stream, text };
      run.logs.push(entry);
      if (run.logs.length > MAX_LOG_LINES) run.logs.shift();
      this._broadcast('run-log', { runId, profileId: profile.id, entry });
    };

    const wireStream = (readable, streamName) => {
      let buf = '';
      readable.setEncoding('utf8');
      readable.on('data', (chunk) => {
        buf += chunk;
        const parts = buf.split('\n');
        buf = parts.pop();
        for (const line of parts) appendLine(streamName, line);
      });
      readable.on('end', () => {
        if (buf.trim()) appendLine(streamName, buf);
      });
    };

    wireStream(child.stdout, 'stdout');
    wireStream(child.stderr, 'stderr');

    child.on('error', (err) => {
      appendLine('stderr', `Process error: ${err.message}`);
    });

    child.on('close', (code, signal) => {
      if (run.status === 'running') {
        run.status = run._stoppedByUser ? 'stopped' : code === 0 ? 'completed' : 'failed';
      }
      run.endedAt = new Date().toISOString();
      run.exitCode = code;
      run.signal = signal;
      run._child = null;
      if (Array.isArray(run._tempPaths)) {
        for (const p of run._tempPaths) fs.unlink(p, () => {});
        run._tempPaths = [];
        run._tasksPath = '';
      } else if (run._tasksPath) {
        fs.unlink(run._tasksPath, () => {});
        run._tasksPath = '';
      }
      this._broadcast('run-ended', this._serializeRun(run, false));
    });

    const serialized = this._serializeRun(run, false);
    this._broadcast('run-started', serialized);
    return serialized;
  }

  stopRun(runId) {
    const run = this.runs.get(runId);
    if (!run) {
      const err = new Error(`Run "${runId}" not found`);
      err.statusCode = 404;
      throw err;
    }
    if (run.status !== 'running' || !run._child) {
      return this._serializeRun(run, false);
    }

    run._stoppedByUser = true;
    const pid = run._child.pid;
    if (process.platform === 'win32' && pid) {
      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          try { run._child?.kill('SIGKILL'); } catch (e) {}
          resolve(this._serializeRun(run, false));
        };
        const timer = setTimeout(finish, 4000);
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 3500, windowsHide: true }, () => {
          clearTimeout(timer);
          finish();
        });
      });
    }
    try { run._child.kill('SIGTERM'); } catch (e) {}
    return Promise.resolve(this._serializeRun(run, false));
  }

  async stopAll() {
    const running = [...this.runs.values()].filter((r) => r.status === 'running');
    await Promise.all(running.map((r) => this.stopRun(r.id)));
    for (const res of this.sseClients) {
      try { res.end(); } catch (e) {}
    }
    this.sseClients.clear();
  }

  hasActiveRunForProfile(profileId) {
    return [...this.runs.values()].some((r) => r.status === 'running' && r.profileId === profileId);
  }

  _serializeRun(run, includeLogs = true) {
    return {
      id: run.id,
      profileId: run.profileId,
      profileName: run.profileName,
      kind: run.kind,
      mode: run.mode,
      browserMode: run.browserMode || 'internal',
      cdpUrl: run.cdpUrl || '',
      label: run.label,
      status: run.status,
      pid: run.pid,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      exitCode: run.exitCode,
      ...(includeLogs ? { logs: run.logs } : {}),
    };
  }

  listRuns(includeLogs = true) {
    return [...this.runs.values()]
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
      .map((r) => this._serializeRun(r, includeLogs));
  }

  _pruneOldRuns() {
    if (this.runs.size <= MAX_HISTORY_RUNS) return;
    const finished = [...this.runs.values()]
      .filter((r) => r.status !== 'running')
      .sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
    while (this.runs.size > MAX_HISTORY_RUNS && finished.length) {
      const oldest = finished.shift();
      this.runs.delete(oldest.id);
    }
  }
}

module.exports = { ProcessManager };
