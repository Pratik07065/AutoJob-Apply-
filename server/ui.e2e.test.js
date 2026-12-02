const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { chromium } = require('playwright-core');
const profileStore = require('./profile-store');
const { createAppServer } = require('./index');

const SETTINGS_PATH = path.join(profileStore.ROOT_DIR, '.ui-settings.json');
const HAD_SETTINGS = fs.existsSync(SETTINGS_PATH);
const PREV_SETTINGS = HAD_SETTINGS ? fs.readFileSync(SETTINGS_PATH, 'utf8') : null;

function restoreSettings() {
  try {
    if (HAD_SETTINGS) fs.writeFileSync(SETTINGS_PATH, PREV_SETTINGS, 'utf8');
    else if (fs.existsSync(SETTINGS_PATH)) fs.unlinkSync(SETTINGS_PATH);
  } catch (e) {}
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function dismissStartupDialogIfOpen(page, remember = true) {
  const visible = await page.locator('#startup-mode-dialog[open]').count();
  if (!visible) return;
  if (remember) await page.check('#startup-remember-choice');
  await page.click('#btn-startup-continue');
  await page.waitForSelector('#startup-mode-dialog', { state: 'hidden' });
}

test('UI E2E: renders all views, creates a profile via 5-step Guided Wizard, runs Quick Check, and cleans up', async (t) => {
  const { server, processManager } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const createdIds = [];
  const browser = await chromium.launch({ channel: 'chrome', headless: true });

  t.after(async () => {
    await browser.close().catch(() => {});
    for (const id of createdIds) {
      try { profileStore.deleteProfile(id); } catch (e) {}
    }
    try { profileStore.setActiveProfileId('default'); } catch (e) {}
    await processManager.stopAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1.page-title:has-text("Workbench")');
  await dismissStartupDialogIfOpen(page);

  // Verify SSE connection indicator
  await page.waitForFunction(() => document.getElementById('sse-label')?.textContent?.includes('Connected'));

  // Navigate to History & verify default applications table loads
  await page.click('button.nav-item[data-view="history"]');
  await page.waitForSelector('h1.page-title:has-text("History")');
  await page.waitForSelector('table.data-table');

  // Navigate to Cold Email Studio
  await page.click('button.nav-item[data-view="email-studio"]');
  await page.waitForSelector('h1.page-title:has-text("Cold Email Studio")');

  // Navigate to Schedules
  await page.click('button.nav-item[data-view="scheduler"]');
  await page.waitForSelector('h1.page-title:has-text("Background Schedules")');

  // Start a new profile via + New Profile
  await page.click('#btn-new-profile');
  await page.waitForSelector('h1.page-title:has-text("New Profile Builder")');

  const uniqueName = `E2E Test ${Date.now()}`;
  const expectedSlug = profileStore.sanitizeSlug(uniqueName);
  createdIds.push(expectedSlug);

  // Step 1
  await page.fill('input[name="__displayName"]', uniqueName);
  await page.fill('input[name="NAME"]', 'E2E Candidate');
  await page.fill('input[name="EMAIL"]', 'e2e@example.com');
  await page.fill('input[name="PHONE"]', '+91 9876500000');
  await page.fill('input[name="LOCATION"]', 'Pune, India');
  await page.click('#btn-next-step');

  // Step 2 (confirm skills guard catches empty skills, then add skills + highlights)
  await page.fill('input[name="CURRENT_ROLE"]', 'Python Developer at Demo');
  await page.fill('input[name="EDUCATION"]', 'B.E. CS (2025)');
  await page.click('#btn-next-step');
  const skillInvalid = await page.locator('#pf-SKILL_INPUT.is-invalid').count();
  assert.equal(skillInvalid, 1, 'Expected SKILLS guardrail to prevent advancing without skills');

  await page.fill('#pf-SKILL_INPUT', 'Python, FastAPI, React');
  await page.click('#btn-add-skill');
  await page.fill('#pf-HL-0', 'Built automated RAG pipeline');
  await page.fill('#pf-HL-1', 'Reduced API latency by 35%');
  await page.click('#btn-next-step');

  // Step 3 (test custom role/location chips + CTC lakhs guardrail)
  await page.click('[data-chip-suggest="JOB_ROLES:AI Developer"]');
  await page.click('[data-chip-suggest="JOB_LOCATIONS:Hyderabad"]');
  await page.fill('input[name="CURRENT_CTC"]', '500000');
  await page.fill('input[name="EXPECTED_CTC"]', '8');
  await page.click('#btn-next-step');
  const ctcInvalid = await page.locator('input[name="CURRENT_CTC"].is-invalid').count();
  assert.equal(ctcInvalid, 1, 'Expected CTC guardrail to reject rupees');

  await page.fill('input[name="CURRENT_CTC"]', '3.5');
  await page.click('#btn-next-step');

  // Step 4 -> Step 5
  await page.waitForSelector('#pf-GOOGLE_EMAIL');
  await page.click('#btn-next-step');

  // Step 5: open .env preview and verify highlights joined with || plus JOB_ROLES/JOB_LOCATIONS
  await page.click('#env-preview-details summary');
  await page.waitForFunction(() => {
    const txt = document.getElementById('env-preview-pre')?.textContent || '';
    return txt.includes('HIGHLIGHTS=Built automated RAG pipeline||Reduced API latency by 35%') &&
      txt.includes('JOB_ROLES=AI Developer') &&
      txt.includes('JOB_LOCATIONS=Hyderabad');
  });

  // Submit & create profile
  await page.click('#btn-save-profile');
  await page.waitForFunction(
    (slug) => document.getElementById('active-profile-select')?.value === slug,
    expectedSlug
  );

  // Run Quick Check on the new profile and verify SSE console receives output
  await page.click('#btn-run-setup-check');
  await page.waitForFunction(
    () => (document.getElementById('console-output')?.textContent || '').includes('Checking setup...'),
    { timeout: 10000 }
  );

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
});

test('UI E2E: supports concurrent Naukri + Wellfound + Cold Email runs and button controls without fetch errors', async (t) => {
  const { server, processManager } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });

  t.after(async () => {
    await browser.close().catch(() => {});
    await processManager.stopAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    restoreSettings();
  });

  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('requestfailed', (req) => failedRequests.push(`${req.url()}: ${req.failure()?.errorText}`));

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1.page-title:has-text("Workbench")');
  await dismissStartupDialogIfOpen(page);
  await page.waitForSelector('button[data-run-kind="naukri"][data-run-mode="dry"]');

  // Test Window Mode segmented toggle works instantly without wiping DOM
  await page.click('button[data-winmode="minimize"]');
  assert.equal(await page.getAttribute('button[data-winmode="minimize"]', 'aria-pressed'), 'true');
  await page.click('button[data-winmode="hidden"]');

  // 1. Start Naukri Dry Run & Wellfound Dry Run concurrently
  await page.click('button[data-run-kind="naukri"][data-run-mode="dry"]');
  await page.click('button[data-run-kind="wellfound"][data-run-mode="dry"]');
  await page.waitForFunction(
    () => document.querySelectorAll('button[data-stop-run]').length >= 2,
    { timeout: 6000 }
  );

  // 2. Switch to Cold Email Studio while Naukri & Wellfound are running and send directly (1-click without Add to Queue)
  await page.click('button.nav-item[data-view="email-studio"]');
  await page.waitForSelector('#ce-recipient');
  await page.fill('#ce-recipient', 'hiring@example.com');
  await page.fill('#ce-company', 'DemoCorp');
  await page.fill('#ce-jd', 'Python Developer');
  await page.click('#btn-start-email');
  await page.waitForSelector('#btn-stop-email', { timeout: 6000 });

  // Confirm all 3 processes are running simultaneously
  const runsPayload = await page.evaluate(() => fetch('/api/runs').then((r) => r.json()));
  const runningKinds = runsPayload.runs.filter((r) => r.status === 'running').map((r) => r.kind).sort();
  assert.deepEqual(runningKinds, ['cold-email', 'naukri', 'wellfound']);

  // 3. Test Export CSV button on History stays on page without 404 navigation
  await page.click('button.nav-item[data-view="history"]');
  await page.waitForSelector('#btn-export-csv');
  await page.click('#btn-export-csv');
  await page.waitForSelector('h1.page-title:has-text("History")');

  // 4. Stop Cold Email & other active runs cleanly via UI
  await page.click('button.nav-item[data-view="email-studio"]');
  await page.waitForSelector('#btn-stop-email');
  await page.click('#btn-stop-email');
  await page.click('button.nav-item[data-view="workbench"]');
  await page.waitForSelector('h1.page-title:has-text("Workbench")');

  assert.deepEqual(failedRequests, [], `Unexpected failed requests: ${failedRequests.join('; ')}`);
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
});

test('UI E2E: Startup Browser Mode dialog supports switching to live External Chrome (CDP) and back', async (t) => {
  // Ensure clean default startup state for this test (restored in t.after)
  try { if (fs.existsSync(SETTINGS_PATH)) fs.unlinkSync(SETTINGS_PATH); } catch (e) {}
  const cdpPort = await getFreePort();
  const externalBrowser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [`--remote-debugging-port=${cdpPort}`],
  });
  const extCtx = await externalBrowser.newContext();
  const extPage = await extCtx.newPage();
  await extPage.setContent('<title>MyDailyBrowserTab</title>');

  const { server, processManager } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const uiBrowser = await chromium.launch({ channel: 'chrome', headless: true });

  t.after(async () => {
    await uiBrowser.close().catch(() => {});
    await externalBrowser.close().catch(() => {});
    await processManager.stopAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    restoreSettings();
  });

  const page = await uiBrowser.newPage({ viewport: { width: 1280, height: 820 } });
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  // Startup dialog opens automatically when rememberStartupChoice is false
  await page.waitForSelector('#startup-mode-dialog[open]');

  // Choose External Browser and point to our running debug Chrome
  await page.click('.mode-choice-card[data-choice-mode="external"]');
  await page.fill('#startup-cdp-url', `http://127.0.0.1:${cdpPort}`);
  await page.click('#btn-startup-probe-cdp');
  await page.waitForFunction(() =>
    (document.getElementById('startup-cdp-status')?.textContent || '').includes('Connected')
  );
  await page.click('#btn-startup-continue');
  await page.waitForSelector('#startup-mode-dialog', { state: 'hidden' });

  // Workbench now displays External Browser mode banner & hides internal window-hiding buttons
  await page.waitForSelector('#btn-wb-check-cdp');
  assert.equal(await page.locator('#btn-win-toggle').count(), 0);

  // Switch back to Internal Browser via header button
  await page.click('#btn-change-browser-mode');
  await page.waitForSelector('#startup-mode-dialog[open]');
  await page.click('.mode-choice-card[data-choice-mode="internal"]');
  await page.click('#btn-startup-continue');
  await page.waitForSelector('#btn-win-toggle');

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
});

test('UI E2E: Recruiter Outreach view manages contacts, bridges emails to Cold Email Studio, and opens History WhatsApp tab', async (t) => {
  const outreachSlug = `test-ui-outreach-${Date.now()}`;
  const created = profileStore.createProfile({
    id: outreachSlug,
    displayName: 'UI Outreach User',
    fields: {
      NAME: 'UI Outreach User',
      EMAIL: 'uioutreach@example.com',
      PHONE: '+91 9876543210',
      LOCATION: 'Hyderabad, India',
      CURRENT_ROLE: 'GenAI Engineer',
      EDUCATION: 'B.E. CS',
      SKILLS: 'Python, LangChain',
      NOTICE_PERIOD: 'Immediate',
      CURRENT_CTC: '0',
      EXPECTED_CTC: '7',
    },
  });

  const { server, processManager } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });

  t.after(async () => {
    await browser.close().catch(() => {});
    try { profileStore.setActiveProfileId('default'); } catch (e) {}
    try { profileStore.deleteProfile(created.id); } catch (e) {}
    await processManager.stopAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await dismissStartupDialogIfOpen(page);

  await page.selectOption('#active-profile-select', created.id);
  await page.click('button.nav-item[data-view="outreach"]');
  await page.waitForSelector('h1.page-title:has-text("Recruiter Outreach")');

  // Verify Draft & Review is active by default
  assert.equal(await page.getAttribute('[data-wa-mode="draft"]', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('[data-wa-mode="live"]', 'aria-pressed'), 'false');

  // Add a manual contact with email & phone via UI
  await page.click('#btn-toggle-manual');
  await page.fill('#mc-name', 'Priya Recruiter');
  await page.fill('#mc-phone', '9811122233');
  await page.fill('#mc-email', 'priya@techhiring.in');
  await page.fill('#mc-role', 'Python Developer');
  await page.click('#manual-contact-form button[type="submit"]');
  await page.waitForSelector('text=Priya Recruiter');

  // Bridge email contact to Cold Email Studio
  await page.click('#btn-send-to-email-studio');
  await page.waitForSelector('h1.page-title:has-text("Cold Email Studio")');
  await page.waitForSelector('text=priya@techhiring.in');

  // Verify History WhatsApp tab renders cleanly
  await page.click('button.nav-item[data-view="history"]');
  await page.waitForSelector('[data-hist-tab="whatsapp"]');
  await page.click('[data-hist-tab="whatsapp"]');
  await page.waitForSelector('caption:has-text("WhatsApp outreach log")');

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
});
