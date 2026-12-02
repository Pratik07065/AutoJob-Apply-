/**
 * Unified Browser Session Adapter — supports:
 *   1. Internal Mode (default): launchPersistentContext(profileDir) with isolated Chrome data
 *   2. External / CDP Mode (opt-in): connectOverCDP(cdpUrl) attaching to the user's running Chrome
 *
 * Guarantees in External / CDP mode:
 *   - Never navigates or closes pre-existing user tabs (always opens fresh owned tabs)
 *   - Tracks popups via page.opener() so user-opened tabs are never touched or auto-closed
 *   - Teardown closes only owned tabs and detaches CDP without closing Chrome
 */
const { chromium: coreChromium } = require('playwright-core');

const DEFAULT_CDP_URL = 'http://127.0.0.1:9222';

function getStealthChromium() {
  try {
    const { addExtra } = require('playwright-extra');
    const c = addExtra(coreChromium);
    c.use(require('puppeteer-extra-plugin-stealth')());
    return c;
  } catch (e) {
    return coreChromium;
  }
}

function normalizeCdpUrl(raw) {
  const s = String(raw || DEFAULT_CDP_URL).trim().replace(/\/+$/, '');
  const u = new URL(s);
  if (!/^https?:$/i.test(u.protocol)) {
    throw new Error(`Invalid CDP protocol: ${u.protocol}`);
  }
  if (!/^(127\.0\.0\.1|localhost|\[::1\]|::1)$/i.test(u.hostname)) {
    throw new Error(`CDP URL must point to loopback (127.0.0.1 or localhost), got "${u.hostname}"`);
  }
  return u.origin;
}

function parseCdpOptions(argv = process.argv, env = process.env) {
  const flagCdp = argv.includes('--cdp');
  const urlArg = argv.find((a) => a.startsWith('--cdp-url='));
  const envMode = String(env.AA_BROWSER_MODE || '').toLowerCase();
  const useCdp = flagCdp || envMode === 'cdp' || envMode === 'external';
  const rawUrl = urlArg ? urlArg.slice('--cdp-url='.length) : (env.AA_CDP_URL || DEFAULT_CDP_URL);
  return {
    useCdp,
    cdpUrl: useCdp ? normalizeCdpUrl(rawUrl) : DEFAULT_CDP_URL,
  };
}

async function probeCdpEndpoint(cdpUrl = DEFAULT_CDP_URL, timeoutMs = 1500) {
  let cleanUrl;
  try {
    cleanUrl = normalizeCdpUrl(cdpUrl);
  } catch (err) {
    return { connected: false, cdpUrl: String(cdpUrl || ''), reason: err.message };
  }

  try {
    const verRes = await fetch(`${cleanUrl}/json/version`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!verRes.ok) {
      return { connected: false, cdpUrl: cleanUrl, reason: `HTTP ${verRes.status}` };
    }
    const version = await verRes.json();

    let openTabsCount = 0;
    try {
      const listRes = await fetch(`${cleanUrl}/json/list`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (listRes.ok) {
        const list = await listRes.json();
        if (Array.isArray(list)) {
          openTabsCount = list.filter((item) => item.type === 'page').length;
        }
      }
    } catch (e) {}

    return {
      connected: true,
      cdpUrl: cleanUrl,
      browser: version.Browser || 'Chrome',
      webSocketDebuggerUrl: version.webSocketDebuggerUrl || '',
      openTabsCount,
    };
  } catch (err) {
    return {
      connected: false,
      cdpUrl: cleanUrl,
      reason: err.name === 'TimeoutError' ? 'Connection timed out' : err.message,
    };
  }
}

async function openBrowserSession({
  profileDir,
  launchOptions = {},
  useStealth = false,
  useCdp = false,
  cdpUrl = DEFAULT_CDP_URL,
}) {
  if (!useCdp) {
    const engine = useStealth ? getStealthChromium() : coreChromium;
    const ctx = await engine.launchPersistentContext(profileDir, launchOptions);
    const pageListeners = new Set();
    const onCtxPage = (p) => {
      for (const fn of pageListeners) fn(p);
    };
    ctx.on('page', onCtxPage);

    return {
      ctx,
      browser: null,
      isCdp: false,
      ownedPages: null,
      async acquirePage() {
        return ctx.pages()[0] || (await ctx.newPage());
      },
      isOwnedPage() {
        return true;
      },
      trackPage() {},
      onOwnedPage(fn) {
        pageListeners.add(fn);
        return () => pageListeners.delete(fn);
      },
      async close() {
        ctx.off?.('page', onCtxPage);
        await ctx.close().catch(() => {});
      },
    };
  }

  const cleanUrl = normalizeCdpUrl(cdpUrl);
  const probe = await probeCdpEndpoint(cleanUrl, 2500);
  if (!probe.connected) {
    throw new Error(
      `Cannot connect to running browser at ${cleanUrl} (${probe.reason}). ` +
        'Start Chrome with --remote-debugging-port=9222 or click "Launch Debug Chrome" in the UI.'
    );
  }

  const cdpTarget = probe.webSocketDebuggerUrl || cleanUrl;
  const browser = await coreChromium.connectOverCDP(cdpTarget);
  const ctx = browser.contexts()[0];
  if (!ctx) {
    await browser.close().catch(() => {});
    throw new Error(`Connected to ${cleanUrl}, but no active browser context was found.`);
  }

  const ownedPages = new Set();
  const pageListeners = new Set();

  const trackPage = (page) => {
    if (!page || ownedPages.has(page)) return page;
    ownedPages.add(page);
    page.once('close', () => ownedPages.delete(page));
    return page;
  };

  const onCtxPage = async (page) => {
    try {
      const opener = await page.opener().catch(() => null);
      if (opener && ownedPages.has(opener)) {
        trackPage(page);
        for (const fn of pageListeners) fn(page);
      }
    } catch (e) {}
  };
  ctx.on('page', onCtxPage);

  return {
    ctx,
    browser,
    isCdp: true,
    ownedPages,
    async acquirePage() {
      const p = await ctx.newPage();
      return trackPage(p);
    },
    isOwnedPage(page) {
      return ownedPages.has(page);
    },
    trackPage,
    onOwnedPage(fn) {
      pageListeners.add(fn);
      return () => pageListeners.delete(fn);
    },
    async close({ keepOwnedTabs = false } = {}) {
      ctx.off?.('page', onCtxPage);
      if (!keepOwnedTabs) {
        await Promise.all(
          [...ownedPages].map((p) => (!p.isClosed() ? p.close().catch(() => {}) : null))
        );
      }
      ownedPages.clear();
      // Detaches Playwright's CDP WebSocket without closing the external Chrome browser
      await browser.close().catch(() => {});
    },
  };
}

module.exports = {
  DEFAULT_CDP_URL,
  normalizeCdpUrl,
  parseCdpOptions,
  probeCdpEndpoint,
  openBrowserSession,
};
