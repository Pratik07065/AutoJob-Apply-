const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const profileStore = require('./profile-store');
const csvService = require('./csv-service');
const profileLock = require('./profile-lock');
const searchBuilder = require('../search-builder');
const { ProcessManager } = require('./process-manager');
const { createAppServer } = require('./index');

const TEST_SLUG = `test-ci-${Date.now()}`;

function cleanupTestProfile() {
  try {
    profileStore.deleteProfile(TEST_SLUG);
  } catch (e) {}
}

test('csvService.parseCsv handles BOM, quotes, and multiline descriptions', () => {
  const sample = '\ufeff"Date","Company","JD"\n"2026-11-26","Acme ""Labs""","Line 1\nLine 2"\n';
  const parsed = csvService.parseCsv(sample);
  assert.deepEqual(parsed.headers, ['Date', 'Company', 'JD']);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].Company, 'Acme "Labs"');
  assert.equal(parsed.rows[0].JD, 'Line 1\nLine 2');
});

test('profileStore isolates profiles, masks secrets, and preserves config.js compatibility', (t) => {
  t.after(cleanupTestProfile);

  assert.throws(
    () =>
      profileStore.createProfile({
        id: TEST_SLUG,
        displayName: 'Test Candidate',
        fields: {
          NAME: 'Test Candidate',
          EMAIL: 'candidate@example.com',
          PHONE: '+91 9999999999',
          LOCATION: 'Pune, India',
          CURRENT_ROLE: 'Backend Engineer at DemoCorp',
          EDUCATION: 'B.E. CS',
          SKILLS: 'Node.js, Python',
          NOTICE_PERIOD: '15 days',
          CURRENT_CTC: '600000',
          EXPECTED_CTC: '10',
        },
      }),
    /Validation failed/
  );

  const created = profileStore.createProfile({
    id: TEST_SLUG,
    displayName: 'Test Candidate',
    fields: {
      NAME: 'Test Candidate',
      EMAIL: 'candidate@example.com',
      PHONE: '+91 9999999999',
      LOCATION: 'Pune, India',
      CURRENT_ROLE: 'Backend Engineer at DemoCorp',
      EDUCATION: 'B.E. CS (2025)',
      YEARS_EXPERIENCE: '1 year',
      SKILLS: 'Node.js, Python, FastAPI',
      HIGHLIGHTS: 'Built APIs||Reduced latency 40%',
      NOTICE_PERIOD: '15 days',
      CURRENT_CTC: '4',
      EXPECTED_CTC: '8',
    },
    secrets: {
      GOOGLE_PASSWORD: 'super-secret-password',
      GEMINI_KEY: 'AIzaTestKey12345',
    },
  });

  assert.equal(created.id, TEST_SLUG);
  assert.equal(created.secrets.hasGooglePassword, true);
  assert.equal(created.secrets.googlePasswordMasked, profileStore.MASKED_SENTINEL);
  assert.equal(created.secrets.geminiKeyHint, '••••2345');
  assert.ok(!created.envPreview.includes('super-secret-password'));
  assert.ok(!created.envPreview.includes('AIzaTestKey12345'));

  // Updating with sentinel keeps existing secrets intact
  profileStore.updateProfile(TEST_SLUG, {
    fields: { LOCATION: 'Bengaluru, India' },
    secrets: { GOOGLE_PASSWORD: profileStore.MASKED_SENTINEL, GEMINI_KEY: '••••2345' },
  });
  const rawEnv = profileStore.parseEnvFile(created.envFile);
  assert.equal(rawEnv.LOCATION, 'Bengaluru, India');
  assert.equal(rawEnv.GOOGLE_PASSWORD, 'super-secret-password');
  assert.equal(rawEnv.GEMINI_KEY, 'AIzaTestKey12345');

  // Invalid PDF rejected, valid PDF saved
  assert.throws(
    () => profileStore.saveResumePdf(TEST_SLUG, { filename: 'cv.pdf', base64: Buffer.from('not-a-pdf-' + 'x'.repeat(120)).toString('base64') }),
    /valid PDF/
  );
  const validPdf = Buffer.from('%PDF-1.4\n' + '0'.repeat(120) + '\n%%EOF', 'ascii').toString('base64');
  const savedPdf = profileStore.saveResumePdf(TEST_SLUG, { filename: 'candidate_cv.pdf', base64: validPdf });
  assert.equal(savedPdf.filename, 'candidate_cv.pdf');
  assert.ok(fs.existsSync(savedPdf.path));

  // Verify config.js reads custom AA_ENV_FILE + AA_DATA_DIR accurately
  const out = execFileSync(
    process.execPath,
    ['-e', 'const c = require("./config"); console.log(JSON.stringify({ name: c.CV.name, resume: c.resumePath, key: c.geminiKey }));'],
    {
      cwd: profileStore.ROOT_DIR,
      env: { ...process.env, AA_ENV_FILE: created.envFile, AA_DATA_DIR: created.dataDir },
      encoding: 'utf8',
    }
  );
  const loaded = JSON.parse(out.trim().split('\n').pop());
  assert.equal(loaded.name, 'Test Candidate');
  assert.equal(loaded.resume, savedPdf.path);
  assert.equal(loaded.key, 'AIzaTestKey12345');
});

test('ProcessManager enforces per-profile Chrome lock conflicts', () => {
  const pm = new ProcessManager();
  pm.runs.set('mock-1', {
    id: 'mock-1',
    profileId: 'default',
    label: 'Naukri Live Apply',
    status: 'running',
    lockDirs: ['.naukri-apply-profile'],
  });
  // Same profile + same Chrome dir conflicts
  assert.ok(pm._findLockConflict('default', ['.naukri-apply-profile']));
  // Different Chrome dir (e.g. Naukri Refresh) does NOT conflict
  assert.equal(pm._findLockConflict('default', ['.naukri-chrome-profile']), null);
  // Different profile does NOT conflict
  assert.equal(pm._findLockConflict('other-user', ['.naukri-apply-profile']), null);

  // External CDP mode allows concurrent different sites, blocks duplicate identical site+cdpUrl
  pm.runs.set('mock-cdp-1', {
    id: 'mock-cdp-1',
    profileId: 'default',
    kind: 'naukri',
    browserMode: 'external',
    cdpUrl: 'http://127.0.0.1:9222',
    label: 'Naukri Dry Run [My Browser]',
    status: 'running',
    lockDirs: [],
  });
  assert.ok(pm._findCdpConflict('naukri', 'http://127.0.0.1:9222'));
  assert.equal(pm._findCdpConflict('cold-email', 'http://127.0.0.1:9222'), null);
});

test('HTTP API serves UI, validates origin, and supports profile lifecycle', async (t) => {
  t.after(cleanupTestProfile);
  const { server, processManager } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await processManager.stopAll();
    await new Promise((resolve) => server.close(resolve));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);

  // Reject cross-origin requests
  const evilRes = await fetch(`${baseUrl}/api/profiles`, {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(evilRes.status, 403);

  // Create + fetch + delete profile via HTTP
  const createRes = await fetch(`${baseUrl}/api/profiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: TEST_SLUG,
      displayName: 'API Test',
      setActive: false,
      fields: {
        NAME: 'API Test',
        EMAIL: 'api@example.com',
        PHONE: '+91 8888888888',
        LOCATION: 'Delhi, India',
        CURRENT_ROLE: 'SDE',
        EDUCATION: 'B.Tech',
        SKILLS: 'JS, Node',
        NOTICE_PERIOD: '30 days',
        CURRENT_CTC: '0',
        EXPECTED_CTC: '5',
      },
    }),
  });
  assert.equal(createRes.status, 201);

  const statsRes = await fetch(`${baseUrl}/api/profiles/${TEST_SLUG}/stats`);
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();
  assert.equal(stats.daily.naukri.cap, 20);

  const delRes = await fetch(`${baseUrl}/api/profiles/${TEST_SLUG}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);

  // Settings & CDP status endpoints
  const settingsRes = await fetch(`${baseUrl}/api/settings`);
  assert.equal(settingsRes.status, 200);
  const cdpRes = await fetch(`${baseUrl}/api/browser/cdp-status?url=${encodeURIComponent('http://192.168.0.1:9222')}`);
  assert.equal(cdpRes.status, 200);
  const cdpBody = await cdpRes.json();
  assert.equal(cdpBody.connected, false);
  assert.match(cdpBody.reason, /loopback/);

  // Profile lockfile cleanup helper
  const tmpLockDir = fs.mkdtempSync(path.join(profileStore.ROOT_DIR, '.ui-locktest-'));
  t.after(() => fs.rmSync(tmpLockDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(tmpLockDir, 'lockfile'), '');
  assert.equal(profileLock.hasLockFile(tmpLockDir), true);
  profileLock.removeStaleLockFiles(tmpLockDir);
  assert.equal(profileLock.hasLockFile(tmpLockDir), false);
});

test('searchBuilder generates dynamic role+location URLs while preserving all static URLs', () => {
  const staticNaukri = [
    'https://www.naukri.com/full-stack-developer-jobs?experience=0',
    'https://www.naukri.com/python-developer-jobs?experience=0',
  ];
  const cv = {
    jobRoles: ['AI Developer', 'Python Developer'],
    jobLocations: ['Hyderabad', 'Remote'],
    jobExperienceList: ['0'],
  };
  const merged = searchBuilder.mergeSiteSearches('naukri', staticNaukri, cv);
  assert.ok(merged.includes('https://www.naukri.com/ai-developer-jobs?experience=0'));
  assert.ok(merged.includes('https://www.naukri.com/ai-developer-jobs-in-hyderabad-secunderabad?experience=0'));
  assert.ok(merged.includes('https://www.naukri.com/remote-python-developer-jobs?experience=0'));
  for (const s of staticNaukri) {
    assert.ok(merged.includes(s), `Static URL must be preserved: ${s}`);
  }
  assert.equal(new Set(merged).size, merged.length, 'Merged URLs must be deduplicated');

  const indeed = searchBuilder.buildDynamicSearches('indeed', cv);
  assert.ok(indeed.includes('https://in.indeed.com/jobs?q=AI+Developer&l=Hyderabad&sort=date&fromage=14'));
  const wellfound = searchBuilder.buildDynamicSearches('wellfound', cv);
  assert.ok(wellfound.includes('https://wellfound.com/role/r/machine-learning-engineer'));
});

test('Outreach HTTP APIs isolate contacts per profile and enforce WhatsApp daily live cap', async (t) => {
  const outreachSlug = `test-outreach-${Date.now()}`;
  const cleanOutreach = () => {
    try { profileStore.deleteProfile(outreachSlug); } catch (e) {}
  };
  t.after(cleanOutreach);

  const created = profileStore.createProfile({
    id: outreachSlug,
    displayName: 'Outreach Tester',
    fields: {
      NAME: 'Outreach Tester',
      EMAIL: 'outreach@example.com',
      PHONE: '+91 9123456789',
      LOCATION: 'Pune, India',
      CURRENT_ROLE: 'Python Developer',
      EDUCATION: 'B.E. CS',
      SKILLS: 'Python, FastAPI',
      NOTICE_PERIOD: '15 days',
      CURRENT_CTC: '0',
      EXPECTED_CTC: '6',
    },
  });

  const { server, processManager } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await processManager.stopAll();
    await new Promise((resolve) => server.close(resolve));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const addRes = await fetch(`${baseUrl}/api/profiles/${outreachSlug}/outreach/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Neha HR',
      phone: '9876543210',
      email: 'neha@hrdemo.in',
      role: 'AI Developer',
      city: 'Bengaluru',
    }),
  });
  assert.equal(addRes.status, 201);
  const addBody = await addRes.json();
  assert.equal(addBody.contacts.length, 1);
  const contactId = addBody.contacts[0].id;

  const patchRes = await fetch(`${baseUrl}/api/profiles/${outreachSlug}/outreach/contacts/${contactId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ waStatus: 'replied' }),
  });
  assert.equal(patchRes.status, 200);
  const patchBody = await patchRes.json();
  assert.equal(patchBody.contact.waStatus, 'replied');

  // Verify hard daily WA live cap rejects runs once daily count reaches cap
  const outreachStore = require('./outreach-store');
  outreachStore.bumpDailyCounter(created.dataDir, 'whatsapp', 15);
  assert.throws(
    () =>
      processManager.startRun({
        profile: created,
        kind: 'whatsapp',
        mode: 'live',
        outreachPayload: { contacts: [{ id: contactId, name: 'Neha HR', phone: '9876543210' }], dailyLimit: 15 },
      }),
    /Daily WhatsApp safety cap reached/
  );

  const exportRes = await fetch(`${baseUrl}/api/profiles/${outreachSlug}/export/outreach-contacts`);
  assert.equal(exportRes.status, 200);
  const csvText = await exportRes.text();
  assert.match(csvText, /Neha HR/);

  const delRes = await fetch(`${baseUrl}/api/profiles/${outreachSlug}/outreach/contacts/${contactId}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
});

test('HTTP server supports Netlify CORS allowlist and AA_UI_PASSWORD token authentication', async (t) => {
  const { server, processManager } = createAppServer({
    allowedOrigins: ['https://my-job-app.netlify.app', 'https://*.netlify.app'],
    uiPassword: 'test-netlify-secret',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await processManager.stopAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Reject unapproved origin
  const badOrigin = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(badOrigin.status, 403);

  // OPTIONS preflight succeeds for allowed Netlify origin without token
  const preflight = await fetch(`${baseUrl}/api/profiles`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://my-job-app.netlify.app' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://my-job-app.netlify.app');

  // Missing or wrong token returns 401
  const unauth = await fetch(`${baseUrl}/api/auth/check`, {
    headers: { Origin: 'https://my-job-app.netlify.app' },
  });
  assert.equal(unauth.status, 401);

  const wrong = await fetch(`${baseUrl}/api/auth/check`, {
    headers: { Origin: 'https://my-job-app.netlify.app', Authorization: 'Bearer wrong' },
  });
  assert.equal(wrong.status, 401);

  // Valid Bearer token succeeds with CORS header
  const ok = await fetch(`${baseUrl}/api/auth/check`, {
    headers: { Origin: 'https://deploy-preview-1--my-job-app.netlify.app', Authorization: 'Bearer test-netlify-secret' },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://deploy-preview-1--my-job-app.netlify.app');
  const okJson = await ok.json();
  assert.equal(okJson.authRequired, true);
});
