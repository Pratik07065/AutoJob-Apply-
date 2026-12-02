/**
 * Auto-Apply Local Workbench Server
 *
 * Pure Node.js HTTP + Server-Sent Events (SSE) server bound strictly to 127.0.0.1.
 * Serves the static UI from ui/ and exposes REST + SSE endpoints for profiles,
 * automation runs, Cold Email Studio, CSV history, window controls, and Task Scheduler.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const profileStore = require('./profile-store');
const csvService = require('./csv-service');
const outreachStore = require('./outreach-store');
const schedulerService = require('./scheduler-service');
const { ProcessManager } = require('./process-manager');
const { inspectProfileDirLock, forceUnlockProfileDir } = require('./profile-lock');
const { restoreBrowserWindows, hideBrowserWindows, SHOW_FLAG } = require('../window-utils');
const { DEFAULT_CDP_URL, normalizeCdpUrl, probeCdpEndpoint } = require('../browser-session');

const UI_DIR = path.join(profileStore.ROOT_DIR, 'ui');
const SETTINGS_FILE = path.join(profileStore.ROOT_DIR, '.ui-settings.json');
const CDP_DEBUG_PROFILE_DIR = path.join(profileStore.ROOT_DIR, '.my-chrome-cdp-profile');
const DEFAULT_PORT = Number(process.env.PORT || process.env.AA_UI_PORT) || 4310;
const BIND_HOST = process.env.AA_BIND_HOST || '127.0.0.1';

function readSettings() {
  const defaults = {
    browserMode: 'internal',
    cdpUrl: DEFAULT_CDP_URL,
    windowMode: 'hidden',
    rememberStartupChoice: false,
  };
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      return {
        browserMode: parsed.browserMode === 'external' ? 'external' : 'internal',
        cdpUrl: parsed.cdpUrl ? normalizeCdpUrl(parsed.cdpUrl) : DEFAULT_CDP_URL,
        windowMode: ['hidden', 'minimize', 'show'].includes(parsed.windowMode) ? parsed.windowMode : 'hidden',
        rememberStartupChoice: Boolean(parsed.rememberStartupChoice),
      };
    }
  } catch (e) {}
  return defaults;
}

function writeSettings(patch = {}) {
  const current = readSettings();
  const next = {
    browserMode:
      patch.browserMode === 'external' ? 'external' : patch.browserMode === 'internal' ? 'internal' : current.browserMode,
    cdpUrl: patch.cdpUrl != null ? normalizeCdpUrl(patch.cdpUrl) : current.cdpUrl,
    windowMode:
      ['hidden', 'minimize', 'show'].includes(patch.windowMode) ? patch.windowMode : current.windowMode,
    rememberStartupChoice:
      typeof patch.rememberStartupChoice === 'boolean' ? patch.rememberStartupChoice : current.rememberStartupChoice,
  };
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, err) {
  const status = err.statusCode || (err.validationErrors ? 400 : 500);
  sendJson(res, status, {
    error: err.message || 'Internal server error',
    ...(err.code ? { code: err.code } : {}),
    ...(err.lockDir ? { lockDir: err.lockDir } : {}),
    ...(err.validationErrors ? { validationErrors: err.validationErrors } : {}),
  });
}

function readJsonBody(req, maxBytes = 22 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Request payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        const err = new Error('Invalid JSON request body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

function readRootEnvSettings() {
  const rootEnv = profileStore.parseEnvFile(path.join(profileStore.ROOT_DIR, '.env'));
  const rawOrigins = process.env.AA_ALLOWED_ORIGINS || rootEnv.AA_ALLOWED_ORIGINS || '';
  const allowedOrigins = String(rawOrigins)
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const uiPassword = process.env.AA_UI_PASSWORD || rootEnv.AA_UI_PASSWORD || '';
  return { allowedOrigins, uiPassword };
}

function matchOriginPattern(origin, pattern) {
  const cleanOrigin = String(origin || '').replace(/\/+$/, '');
  const cleanPat = String(pattern || '').replace(/\/+$/, '');
  if (!cleanOrigin || !cleanPat) return false;
  if (cleanPat === '*') return false;
  if (!cleanPat.includes('*')) return cleanOrigin.toLowerCase() === cleanPat.toLowerCase();
  const escaped = cleanPat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+');
  return new RegExp(`^${escaped}$`, 'i').test(cleanOrigin);
}

function isOriginAllowed(origin, allowedOrigins = []) {
  if (!origin) return true;
  if (LOOPBACK_ORIGIN_RE.test(origin)) return true;
  return allowedOrigins.some((pat) => matchOriginPattern(origin, pat));
}

function isRequestAllowed(req, allowedOrigins = []) {
  const host = String(req.headers.host || '');
  const origin = String(req.headers.origin || '');
  if (origin && !isOriginAllowed(origin, allowedOrigins)) return false;
  if (host && !LOOPBACK_HOST_RE.test(host) && !allowedOrigins.length && BIND_HOST === '127.0.0.1') {
    return false;
  }
  return true;
}

function applyCorsHeaders(req, res, allowedOrigins = []) {
  const origin = String(req.headers.origin || '');
  if (origin && isOriginAllowed(origin, allowedOrigins) && !LOOPBACK_ORIGIN_RE.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    // Required by Chrome Private Network Access when https://*.netlify.app calls http://127.0.0.1:4310
    if (String(req.headers['access-control-request-private-network'] || '').toLowerCase() === 'true') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
  }
}

function tokensMatch(provided, expected) {
  const a = crypto.createHash('sha256').update(String(provided || '')).digest();
  const b = crypto.createHash('sha256').update(String(expected || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

function verifyApiAuth(req, urlObj, uiPassword) {
  const host = String(req.headers.host || '');
  const origin = String(req.headers.origin || '');
  const isRemoteOrigin = Boolean(origin && !LOOPBACK_ORIGIN_RE.test(origin));
  const isRemoteHost = Boolean(host && !LOOPBACK_HOST_RE.test(host));
  if (!isRemoteOrigin && !isRemoteHost) {
    return { ok: true };
  }
  if (!uiPassword) {
    return { ok: false, error: 'Server has no AA_UI_PASSWORD set in .env for remote access' };
  }
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const queryToken = urlObj.searchParams.get('token') || '';
  const candidate = bearer || queryToken;
  if (!candidate || !tokensMatch(candidate, uiPassword)) {
    return { ok: false, error: 'Invalid or missing API access token' };
  }
  return { ok: true };
}

function serveStatic(reqPath, res) {
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const resolved = path.resolve(UI_DIR, rel);
  if (!resolved.startsWith(UI_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  const stream = fs.createReadStream(resolved);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function createAppServer(options = {}) {
  const processManager = new ProcessManager();
  const envCfg = readRootEnvSettings();
  const allowedOrigins = Array.isArray(options.allowedOrigins) ? options.allowedOrigins : envCfg.allowedOrigins;
  const uiPassword = options.uiPassword !== undefined ? String(options.uiPassword || '') : envCfg.uiPassword;

  const requestHandler = async (req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});

    if (!isRequestAllowed(req, allowedOrigins)) {
      return sendJson(res, 403, { error: 'Forbidden host or origin' });
    }

    applyCorsHeaders(req, res, allowedOrigins);
    const urlObj = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;
    const method = req.method.toUpperCase();

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed' });
      }
      return serveStatic(pathname, res);
    }

    const auth = verifyApiAuth(req, urlObj, uiPassword);
    if (!auth.ok) {
      return sendJson(res, 401, { error: auth.error, authRequired: true });
    }

    try {
      // --- Auth & Health ---
      if (method === 'GET' && pathname === '/api/auth/check') {
        return sendJson(res, 200, { ok: true, authRequired: Boolean(uiPassword) });
      }
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, platform: process.platform, pid: process.pid });
      }

      // --- Settings ---
      if (method === 'GET' && pathname === '/api/settings') {
        return sendJson(res, 200, { settings: readSettings() });
      }

      if (method === 'PUT' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, { settings: writeSettings(body) });
        } catch (err) {
          err.statusCode = 400;
          throw err;
        }
      }

      // --- External Browser (CDP) Probe & Launcher ---
      if (method === 'GET' && pathname === '/api/browser/cdp-status') {
        const targetUrl = urlObj.searchParams.get('url') || readSettings().cdpUrl;
        const status = await probeCdpEndpoint(targetUrl, 1500);
        return sendJson(res, 200, status);
      }

      if (method === 'POST' && pathname === '/api/browser/launch-cdp') {
        const body = await readJsonBody(req);
        let targetUrl;
        try {
          targetUrl = normalizeCdpUrl(body.cdpUrl || readSettings().cdpUrl);
        } catch (err) {
          err.statusCode = 400;
          throw err;
        }
        const existing = await probeCdpEndpoint(targetUrl, 1200);
        if (existing.connected) {
          return sendJson(res, 200, { alreadyRunning: true, ...existing });
        }
        const chrome = findChromeExecutable();
        if (!chrome) {
          const err = new Error('Google Chrome executable was not found in standard Windows locations.');
          err.statusCode = 404;
          throw err;
        }
        const port = new URL(targetUrl).port || '9222';
        fs.mkdirSync(CDP_DEBUG_PROFILE_DIR, { recursive: true });
        spawn(
          chrome,
          [
            `--remote-debugging-port=${port}`,
            `--user-data-dir=${CDP_DEBUG_PROFILE_DIR}`,
            '--no-first-run',
            '--no-default-browser-check',
          ],
          { detached: true, stdio: 'ignore' }
        ).unref();

        let probe = { connected: false };
        for (let i = 0; i < 16; i++) {
          await new Promise((r) => setTimeout(r, 250));
          probe = await probeCdpEndpoint(targetUrl, 600);
          if (probe.connected) break;
        }
        return sendJson(res, 200, { launched: true, ...probe });
      }

      if (method === 'POST' && pathname === '/api/browser/unlock-profile') {
        const body = await readJsonBody(req);
        const profile = profileStore.getProfileDetail(body.profileId || profileStore.getActiveProfileId());
        const dirs = processManager.getLockDirsForKind(body.kind, body.mode || 'dry');
        let killed = 0;
        for (const rel of dirs) {
          const resUnlock = await forceUnlockProfileDir(path.join(profile.dataDir, rel));
          killed += resUnlock.killed;
        }
        return sendJson(res, 200, { unlocked: true, killed, dirs });
      }

      // --- SSE Log Stream ---
      if (method === 'GET' && pathname === '/api/runs/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        processManager.addSseClient(res);
        return;
      }

      // --- Profiles ---
      if (method === 'GET' && pathname === '/api/profiles') {
        return sendJson(res, 200, {
          activeId: profileStore.getActiveProfileId(),
          profiles: profileStore.listProfiles(),
        });
      }

      if (method === 'POST' && pathname === '/api/profiles/active') {
        const body = await readJsonBody(req);
        const activeId = profileStore.setActiveProfileId(body.profileId);
        return sendJson(res, 200, { activeId });
      }

      if (method === 'POST' && pathname === '/api/profiles/preview-env') {
        const body = await readJsonBody(req);
        let existingEnv = {};
        if (body.profileId) {
          const paths = profileStore.resolveProfilePaths(body.profileId);
          existingEnv = profileStore.parseEnvFile(paths.envFile);
        }
        const envPreview = profileStore.buildEnvPreview(body.fields || {}, body.secrets || {}, existingEnv);
        return sendJson(res, 200, { envPreview });
      }

      if (method === 'POST' && pathname === '/api/profiles') {
        const body = await readJsonBody(req);
        const created = profileStore.createProfile(body);
        if (body.setActive !== false) {
          profileStore.setActiveProfileId(created.id);
        }
        return sendJson(res, 201, { profile: created, activeId: profileStore.getActiveProfileId() });
      }

      const outreachMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/outreach\/contacts(?:\/(import|[^/]+))?$/);
      if (outreachMatch) {
        const profileId = decodeURIComponent(outreachMatch[1]);
        const tail = outreachMatch[2] ? decodeURIComponent(outreachMatch[2]) : '';
        const detail = profileStore.getProfileDetail(profileId);

        if (method === 'GET' && !tail) {
          return sendJson(res, 200, {
            contacts: outreachStore.listContacts(detail.dataDir),
            limits: {
              waDailyCap: outreachStore.MAX_DAILY_WA,
              scanDailyCap: outreachStore.MAX_DAILY_SCAN,
              waSentToday: outreachStore.readDailyCounter(detail.dataDir, 'whatsapp').count,
              scannedToday: outreachStore.readDailyCounter(detail.dataDir, 'linkedin-scan').count,
            },
          });
        }

        if (method === 'POST' && !tail) {
          const body = await readJsonBody(req);
          const list = Array.isArray(body.contacts) ? body.contacts : [body];
          const resAdd = outreachStore.addContacts(detail.dataDir, list, body.source || 'manual');
          return sendJson(res, 201, {
            ...resAdd,
            contacts: outreachStore.listContacts(detail.dataDir),
          });
        }

        if (method === 'POST' && tail === 'import') {
          const body = await readJsonBody(req);
          const resImport = outreachStore.importContactsCsv(detail.dataDir, body.csvText || '');
          return sendJson(res, 200, {
            ...resImport,
            contacts: outreachStore.listContacts(detail.dataDir),
          });
        }

        if (method === 'PATCH' && tail && tail !== 'import') {
          const body = await readJsonBody(req);
          const contact = outreachStore.updateContact(detail.dataDir, tail, body);
          return sendJson(res, 200, { contact });
        }

        if (method === 'DELETE' && tail && tail !== 'import') {
          const deleted = outreachStore.deleteContact(detail.dataDir, tail);
          return sendJson(res, 200, deleted);
        }
      }

      const profileMatch = pathname.match(/^\/api\/profiles\/([^/]+)(?:\/(resume|stats|history|export\/(applications|emails|whatsapp|outreach-contacts)))?$/);
      if (profileMatch) {
        const profileId = decodeURIComponent(profileMatch[1]);
        const sub = profileMatch[2] || '';
        const exportKind = profileMatch[3] || '';

        if (method === 'GET' && !sub) {
          return sendJson(res, 200, { profile: profileStore.getProfileDetail(profileId) });
        }

        if (method === 'PUT' && !sub) {
          const body = await readJsonBody(req);
          const updated = profileStore.updateProfile(profileId, body);
          return sendJson(res, 200, { profile: updated });
        }

        if (method === 'DELETE' && !sub) {
          if (processManager.hasActiveRunForProfile(profileId)) {
            const err = new Error('Stop active runs for this profile before deleting it');
            err.statusCode = 409;
            throw err;
          }
          return sendJson(res, 200, profileStore.deleteProfile(profileId));
        }

        if (method === 'POST' && sub === 'resume') {
          const body = await readJsonBody(req);
          const saved = profileStore.saveResumePdf(profileId, body);
          return sendJson(res, 200, { resume: saved, profile: profileStore.getProfileDetail(profileId) });
        }

        if (method === 'GET' && sub === 'stats') {
          const detail = profileStore.getProfileDetail(profileId);
          const stats = csvService.getDailyStats(detail.dataDir);
          return sendJson(res, 200, { profileId: detail.id, sessions: detail.sessions, ...stats });
        }

        if (method === 'GET' && sub === 'history') {
          const detail = profileStore.getProfileDetail(profileId);
          return sendJson(res, 200, csvService.getHistory(detail.dataDir));
        }

        if (method === 'GET' && exportKind) {
          const detail = profileStore.getProfileDetail(profileId);
          if (exportKind === 'outreach-contacts') {
            const csvPayload = outreachStore.exportContactsCsv(detail.dataDir);
            res.writeHead(200, {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': `attachment; filename="${detail.id}-outreach-contacts.csv"`,
            });
            res.end(csvPayload);
            return;
          }
          const filename =
            exportKind === 'emails'
              ? 'sent-emails.csv'
              : exportKind === 'whatsapp'
              ? 'whatsapp-outreach.csv'
              : 'applications.csv';
          const filePath = path.join(detail.dataDir, filename);
          if (!fs.existsSync(filePath)) {
            return sendJson(res, 404, { error: `${filename} has not been created yet for this profile` });
          }
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${detail.id}-${filename}"`,
          });
          const csvStream = fs.createReadStream(filePath);
          csvStream.on('error', () => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
          });
          res.on('close', () => csvStream.destroy());
          csvStream.pipe(res);
          return;
        }
      }

      // --- Automation Runs ---
      if (method === 'GET' && pathname === '/api/runs') {
        return sendJson(res, 200, { runs: processManager.listRuns(true) });
      }

      if (method === 'POST' && pathname === '/api/runs/start') {
        const body = await readJsonBody(req);
        const profile = profileStore.getProfileDetail(body.profileId || profileStore.getActiveProfileId());
        const savedSettings = readSettings();
        const browserMode = body.browserMode || savedSettings.browserMode || 'internal';
        const cdpUrl = body.cdpUrl || savedSettings.cdpUrl || DEFAULT_CDP_URL;

        if ((browserMode === 'external' || browserMode === 'cdp') && body.kind !== 'check-setup') {
          let cleanCdp;
          try {
            cleanCdp = normalizeCdpUrl(cdpUrl);
          } catch (err) {
            err.statusCode = 400;
            throw err;
          }
          const probe = await probeCdpEndpoint(cleanCdp, 1500);
          if (!probe.connected) {
            const err = new Error(
              `Your external Chrome browser is not reachable at ${cleanCdp}. Start Chrome with --remote-debugging-port=9222 or click "Launch Debug Chrome" first.`
            );
            err.statusCode = 400;
            throw err;
          }
        } else {
          // Inspect physical Chrome profile directories for outside/scheduled locks or stale crash lockfiles
          const dirs = processManager.getLockDirsForKind(body.kind, body.mode || 'dry');
          for (const rel of dirs) {
            const fullDir = path.join(profile.dataDir, rel);
            const lockInfo = await inspectProfileDirLock(fullDir);
            if (lockInfo.locked) {
              const err = new Error(
                `Chrome profile "${rel}" is already in use by an outside Chrome process (such as a running Windows Task Scheduler job or an open window).`
              );
              err.statusCode = 409;
              err.code = 'PROFILE_LOCKED_EXTERNAL';
              err.lockDir = rel;
              throw err;
            }
          }
        }

        const run = processManager.startRun({
          profile,
          kind: body.kind,
          mode: body.mode || 'dry',
          windowMode: body.windowMode || 'hidden',
          forceCv: Boolean(body.forceCv),
          tasks: body.tasks || [],
          scanConfig: body.scanConfig || null,
          outreachPayload: body.outreachPayload || null,
          browserMode,
          cdpUrl,
        });
        return sendJson(res, 201, { run });
      }

      const stopMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stop$/);
      if (method === 'POST' && stopMatch) {
        const run = await processManager.stopRun(decodeURIComponent(stopMatch[1]));
        return sendJson(res, 200, { run });
      }

      // --- Window Visibility Controls ---
      if (method === 'GET' && pathname === '/api/windows') {
        return sendJson(res, 200, { showingPaused: fs.existsSync(SHOW_FLAG) });
      }

      if (method === 'POST' && pathname === '/api/windows') {
        const body = await readJsonBody(req);
        const profile = profileStore.getProfileDetail(body.profileId || profileStore.getActiveProfileId());
        const dirs = Object.values(profileStore.CHROME_SESSION_DIRS).map((d) => path.join(profile.dataDir, d));
        const action = body.action === 'hide' ? 'hide' : 'show';

        if (action === 'show') {
          fs.writeFileSync(SHOW_FLAG, new Date().toISOString(), 'utf8');
          const counts = await Promise.all(dirs.map((d) => restoreBrowserWindows(d).catch(() => 0)));
          const changed = counts.reduce((a, b) => a + b, 0);
          return sendJson(res, 200, { action, changed, showingPaused: true });
        }

        try { fs.unlinkSync(SHOW_FLAG); } catch (e) {}
        const counts = await Promise.all(dirs.map((d) => hideBrowserWindows(d).catch(() => 0)));
        const changed = counts.reduce((a, b) => a + b, 0);
        return sendJson(res, 200, { action, changed, showingPaused: false });
      }

      // --- Windows Task Scheduler ---
      if (method === 'GET' && pathname === '/api/scheduler') {
        const profileId = urlObj.searchParams.get('profileId') || profileStore.getActiveProfileId();
        const profile = profileStore.getProfileDetail(profileId);
        const status = await schedulerService.getScheduleStatus(profile);
        return sendJson(res, 200, status);
      }

      if (method === 'POST' && pathname === '/api/scheduler') {
        const body = await readJsonBody(req);
        const profile = profileStore.getProfileDetail(body.profileId || profileStore.getActiveProfileId());
        let status;
        switch (body.action) {
          case 'register':
            status = await schedulerService.registerTasks(profile, body.keys || null);
            break;
          case 'remove':
            status = await schedulerService.removeTasks(profile, body.keys || null);
            break;
          case 'enable':
            status = await schedulerService.setTaskEnabled(profile, body.key, true);
            break;
          case 'disable':
            status = await schedulerService.setTaskEnabled(profile, body.key, false);
            break;
          case 'run-now':
            status = await schedulerService.runTaskNow(profile, body.key);
            break;
          default: {
            const err = new Error(`Unsupported scheduler action: "${body.action}"`);
            err.statusCode = 400;
            throw err;
          }
        }
        return sendJson(res, 200, status);
      }

      sendJson(res, 404, { error: 'API route not found' });
    } catch (err) {
      sendError(res, err);
    }
  };

  const server = http.createServer(requestHandler);
  return { server, processManager, requestHandler };
}

function findChromeExecutable() {
  const candidates = [
    path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['LOCALAPPDATA'] || '', 'Google\\Chrome\\Application\\chrome.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function openDesktopWindow(url) {
  if (process.platform !== 'win32') return;
  const chrome = findChromeExecutable();
  if (chrome) {
    spawn(chrome, [`--app=${url}`, '--window-size=1320,860'], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
}

if (require.main === module) {
  process.on('uncaughtException', (err) => {
    console.error('[workbench] uncaughtException (kept alive):', err && err.message ? err.message : err);
  });
  process.on('unhandledRejection', (err) => {
    console.error('[workbench] unhandledRejection (kept alive):', err && err.message ? err.message : err);
  });

  const { server, processManager, requestHandler } = createAppServer();
  const shouldOpen = process.argv.includes('--open') || process.env.AA_UI_OPEN === '1';

  server.listen(DEFAULT_PORT, BIND_HOST, () => {
    const addr = server.address();
    const url = `http://${BIND_HOST === '0.0.0.0' ? '127.0.0.1' : BIND_HOST}:${addr.port}`;
    console.log(`Auto-Apply Workbench running at ${url} (bind=${BIND_HOST})`);
    if (BIND_HOST === '127.0.0.1') {
      // Also bind IPv6 loopback (::1) if available so http://localhost:4310 works seamlessly on Windows
      const ipv6Server = http.createServer(requestHandler);
      ipv6Server.on('error', () => {});
      ipv6Server.listen(addr.port, '::1');
      server.once('close', () => ipv6Server.close());
    }
    if (shouldOpen) openDesktopWindow(url);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      const url = `http://127.0.0.1:${DEFAULT_PORT}`;
      console.log(`Auto-Apply Workbench already running at ${url}`);
      if (shouldOpen) openDesktopWindow(url);
      process.exit(0);
    }
    console.error('Server error:', err);
    process.exit(1);
  });

  const shutdown = async () => {
    console.log('\nStopping active automation runs and shutting down...');
    await processManager.stopAll();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createAppServer };
