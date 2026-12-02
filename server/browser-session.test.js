const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { chromium } = require('playwright-core');
const {
  normalizeCdpUrl,
  parseCdpOptions,
  probeCdpEndpoint,
  openBrowserSession,
} = require('../browser-session');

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

test('normalizeCdpUrl rejects non-loopback hosts and parses CDP CLI/env flags', () => {
  assert.equal(normalizeCdpUrl('http://127.0.0.1:9222/'), 'http://127.0.0.1:9222');
  assert.equal(normalizeCdpUrl('http://localhost:9333'), 'http://localhost:9333');
  assert.throws(() => normalizeCdpUrl('http://192.168.1.50:9222'), /loopback/);
  assert.throws(() => normalizeCdpUrl('https://evil.example:9222'), /loopback/);

  assert.deepEqual(parseCdpOptions(['node', 'script.js'], {}), {
    useCdp: false,
    cdpUrl: 'http://127.0.0.1:9222',
  });
  assert.deepEqual(parseCdpOptions(['node', 'script.js', '--cdp', '--cdp-url=http://localhost:9444'], {}), {
    useCdp: true,
    cdpUrl: 'http://localhost:9444',
  });
  assert.deepEqual(parseCdpOptions(['node', 'script.js'], { AA_BROWSER_MODE: 'external', AA_CDP_URL: 'http://127.0.0.1:9555' }), {
    useCdp: true,
    cdpUrl: 'http://127.0.0.1:9555',
  });
});

test('probeCdpEndpoint and openBrowserSession report clear error when CDP port is closed', async () => {
  const deadPort = await getFreePort();
  const cdpUrl = `http://127.0.0.1:${deadPort}`;
  const probe = await probeCdpEndpoint(cdpUrl, 500);
  assert.equal(probe.connected, false);

  await assert.rejects(
    () => openBrowserSession({ useCdp: true, cdpUrl }),
    /Cannot connect to running browser/
  );
});

test('External CDP session creates owned tab, leaves pre-existing user tab and Chrome running on close', async (t) => {
  const port = await getFreePort();
  const externalBrowser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [`--remote-debugging-port=${port}`],
  });
  const externalCtx = await externalBrowser.newContext();
  const userTab = await externalCtx.newPage();
  await userTab.setContent('<title>UserExistingTab</title>');

  t.after(async () => {
    await externalBrowser.close().catch(() => {});
  });

  const cdpUrl = `http://127.0.0.1:${port}`;
  const probe = await probeCdpEndpoint(cdpUrl, 1500);
  assert.equal(probe.connected, true, `Expected Chrome CDP on ${cdpUrl}: ${probe.reason}`);

  const session = await openBrowserSession({ useCdp: true, cdpUrl });
  assert.equal(session.isCdp, true);

  const initialPages = session.ctx.pages();
  assert.ok(initialPages.length >= 1);
  assert.equal(session.isOwnedPage(initialPages[0]), false, 'Pre-existing user tab must NOT be owned');

  const ownedPage = await session.acquirePage();
  assert.equal(session.isOwnedPage(ownedPage), true);
  await ownedPage.setContent('<title>AutomationOwnedTab</title>');

  // Close session -> must close ownedPage, leave initial user tab, and leave Chrome alive!
  await session.close();

  const afterProbe = await probeCdpEndpoint(cdpUrl, 1000);
  assert.equal(afterProbe.connected, true, 'External Chrome must remain open after CDP session detach');

  const listRes = await fetch(`${cdpUrl}/json/list`);
  const tabs = await listRes.json();
  const titles = tabs.filter((x) => x.type === 'page').map((x) => x.title);
  assert.ok(titles.includes('UserExistingTab'), 'User existing tab must still be open');
  assert.ok(!titles.includes('AutomationOwnedTab'), 'Automation owned tab must be closed');
});
