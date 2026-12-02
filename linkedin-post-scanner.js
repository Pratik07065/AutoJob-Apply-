/**
 * LinkedIn Hiring-Post Scanner — Playwright Runner
 *
 * Extracts publicly shared recruiter phone numbers and emails from LinkedIn
 * content search posts (`linkedin.com/search/results/content/`) with strict
 * anti-restriction safeguards:
 *   - Read-only DOM extraction (never touches /messaging/ or connection requests)
 *   - Max 20 contacts / 15 scroll rounds per run, 40/day safety ceiling
 *   - Immediate clean abort on login wall, checkpoint, or CAPTCHA
 *
 * Usage:
 *   node linkedin-post-scanner.js login
 *   node linkedin-post-scanner.js [--show|--minimize] [--cdp]
 */
const fs = require('fs');
const path = require('path');
const { CV } = require('./config');
const { openBrowserSession, parseCdpOptions } = require('./browser-session');
const { hideBrowserWindows, minimizeBrowserWindows } = require('./window-utils');
const extractor = require('./outreach-extractor');
const outreachStore = require('./server/outreach-store');

const CDP_OPTS = parseCdpOptions(process.argv, process.env);
const DATA_DIR = process.env.AA_DATA_DIR ? path.resolve(process.env.AA_DATA_DIR) : __dirname;
const PROFILE_DIR = path.join(DATA_DIR, '.linkedin-chrome-profile');
const LOGIN_MODE = process.argv.includes('login');
const SHOW_WINDOW = process.argv.includes('--show') || LOGIN_MODE;
const MINIMIZE_ONLY = process.argv.includes('--minimize');

const MAX_CONTACTS_PER_RUN = 20;
const MAX_SCROLL_ROUNDS = 15;
const MAX_QUERIES_PER_RUN = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randBetween = (min, max) => Math.floor(min + Math.random() * (max - min));

function readScanConfig() {
  let raw = {};
  if (process.env.AA_SCAN_CONFIG_JSON && fs.existsSync(process.env.AA_SCAN_CONFIG_JSON)) {
    try {
      raw = JSON.parse(fs.readFileSync(process.env.AA_SCAN_CONFIG_JSON, 'utf8'));
    } catch (e) {}
  }
  const rolesRaw = raw.roles || (CV.jobRoles && CV.jobRoles.length ? CV.jobRoles.join(', ') : CV.currentRole || 'Python Developer');
  const roles = String(rolesRaw)
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const primaryRole = roles[0] || 'Developer';
  const city = String(raw.city || '').trim();
  const focus = ['whatsapp', 'email', 'both'].includes(raw.focus) ? raw.focus : 'both';
  const keywordsOnly = raw.keywordsOnly !== false;
  const target = Math.min(MAX_CONTACTS_PER_RUN, Math.max(1, Number(raw.targetContacts) || 15));
  const skipWords = raw.skipWords
    ? String(raw.skipWords)
        .split(/[,\n]/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : extractor.DEFAULT_SKIP_WORDS;

  return { roles, primaryRole, city, focus, keywordsOnly, target, skipWords };
}

function buildSearchQueries({ primaryRole, city, focus }) {
  const join = (...parts) => parts.filter(Boolean).join(' ');
  const waQueries = [
    join('hiring', primaryRole, 'whatsapp', city),
    join('hiring', primaryRole, city, 'share resume whatsapp'),
  ];
  const emailQueries = [
    join('hiring', primaryRole, 'email', city),
    join('hiring', primaryRole, city, 'send resume to'),
  ];
  if (focus === 'whatsapp') return waQueries.slice(0, MAX_QUERIES_PER_RUN);
  if (focus === 'email') return emailQueries.slice(0, MAX_QUERIES_PER_RUN);
  return [waQueries[0], emailQueries[0]];
}

async function detectSecurityWall(page) {
  const url = page.url().toLowerCase();
  if (/\/(login|uas\/login|checkpoint|challenge|authwall)/.test(url)) {
    return `LinkedIn requested login or security checkpoint (${url}).`;
  }
  const flagged = await page
    .evaluate(() => {
      if (document.querySelector('iframe[src*="captcha" i], #captcha-internal')) return 'CAPTCHA detected';
      const txt = (document.body?.innerText || '').slice(0, 2500);
      if (/let'?s do a quick security check|unusual activity|verify you'?re a human|sign in to view/i.test(txt)) {
        return 'LinkedIn security verification or sign-in wall shown';
      }
      return '';
    })
    .catch(() => '');
  return flagged;
}

async function scrapeVisiblePosts(page) {
  await page
    .evaluate(() => {
      const clickables = [...document.querySelectorAll('button')].filter((b) => {
        const txt = (b.innerText || '').trim();
        return /^(…|\.\.\.)?\s*(see )?more$/i.test(txt) && b.getAttribute('aria-expanded') !== 'true';
      });
      const legacy = [...document.querySelectorAll('.feed-shared-inline-show-more-text__see-more-less-toggle, button.see-more')];
      for (const btn of [...clickables, ...legacy]) {
        try {
          if (btn.offsetParent !== null) btn.click();
        } catch (e) {}
      }
    })
    .catch(() => {});

  await sleep(600);

  return page.evaluate(() => {
    const textOf = (el) => (el?.innerText || '').trim();
    let cards = [...document.querySelectorAll('[data-view-name="feed-full-update"]')];
    if (!cards.length) {
      cards = [...document.querySelectorAll('[data-urn^="urn:li:activity"], .feed-shared-update-v2, [data-id^="urn:li:activity"]')];
    }
    if (!cards.length) {
      cards = [...document.querySelectorAll('main [role="listitem"], [role="main"] [role="listitem"]')].filter(
        (li) =>
          (li.getAttribute('componentkey') || '').startsWith('update-card-focus') ||
          /^\s*feed post\b/i.test(li.innerText || '')
      );
    }

    return cards.map((post) => {
      const urn =
        post.getAttribute('data-urn') ||
        post.getAttribute('data-id') ||
        (post.closest('[componentkey^="update-card-focus"]')?.getAttribute('componentkey') || '').replace('update-card-focus', '');
      const textEl = post.querySelector(
        '[data-view-name="feed-commentary"], .update-components-text, .feed-shared-update-v2__description, .feed-shared-text'
      );
      const actor = post.querySelector('[data-view-name="feed-actor"]');
      const nameEl =
        actor ||
        post.querySelector(
          '.update-components-actor__title span[aria-hidden="true"], .update-components-actor__name span[aria-hidden="true"], .update-components-actor__title'
        );
      const profileLink = (actor || post).querySelector('a[href*="/in/"], a[href*="/company/"]')?.href?.split('?')[0] || '';
      const lines = (post.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
      const afterFeedLabel = /^feed post$/i.test(lines[0] || '') ? lines[1] : '';
      const rawText = textOf(textEl) || textOf(post);
      const authorName = (textOf(nameEl).split('\n')[0] || afterFeedLabel || '').trim();
      const postUrl = /^urn:li:activity/.test(urn)
        ? `https://www.linkedin.com/feed/update/${urn}/`
        : profileLink || location.href;

      return {
        urn: urn || `${authorName}|${rawText.slice(0, 64)}`,
        text: rawText,
        authorName,
        postUrl,
      };
    });
  });
}

(async () => {
  if (LOGIN_MODE) {
    console.log('\n[LINKEDIN LOGIN] Launching Chrome for LinkedIn sign-in...');
    const session = await openBrowserSession({
      profileDir: PROFILE_DIR,
      useStealth: true,
      useCdp: CDP_OPTS.useCdp,
      cdpUrl: CDP_OPTS.cdpUrl,
      launchOptions: {
        channel: 'chrome',
        headless: false,
        viewport: { width: 1280, height: 900 },
        args: ['--disable-blink-features=AutomationControlled'],
      },
    });
    const page = await session.acquirePage();
    await page.goto('https://www.linkedin.com/login', { waitUntil: 'domcontentloaded' });
    console.log('👉 Sign into LinkedIn in the Chrome window, then close the tab/window to save your session.');
    await page.waitForEvent('close', { timeout: 0 }).catch(() => {});
    await session.close({ keepOwnedTabs: session.isCdp });
    if (!session.isCdp) console.log('[OK] LinkedIn session saved.');
    process.exit(0);
  }

  const dailyBefore = outreachStore.readDailyCounter(DATA_DIR, 'linkedin-scan');
  const remainingDaily = Math.max(0, outreachStore.MAX_DAILY_SCAN - dailyBefore.count);
  if (remainingDaily <= 0) {
    console.log(
      `[SAFETY STOP] LinkedIn daily scan cap reached (${dailyBefore.count}/${outreachStore.MAX_DAILY_SCAN} contacts today). Resume tomorrow to protect your account.`
    );
    process.exit(0);
  }

  const cfg = readScanConfig();
  const runCap = Math.min(cfg.target, remainingDaily);
  const queries = buildSearchQueries(cfg);
  console.log(
    `[LINKEDIN SCAN] Roles: ${cfg.roles.join(', ')} | City: ${cfg.city || 'All India'} | Focus: ${cfg.focus} | Cap: ${runCap} contact(s)`
  );

  const launchOptions = {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1280, height: 900 },
    args: [
      '--disable-blink-features=AutomationControlled',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      SHOW_WINDOW ? '--window-position=40,40' : '--window-position=-32000,-32000',
    ],
  };

  let session;
  let totalAdded = 0;
  let waAdded = 0;
  let emailOnlyAdded = 0;
  const seenKeys = new Set();

  try {
    session = await openBrowserSession({
      profileDir: PROFILE_DIR,
      useStealth: true,
      useCdp: CDP_OPTS.useCdp,
      cdpUrl: CDP_OPTS.cdpUrl,
      launchOptions,
    });
    const page = await session.acquirePage();
    if (!session.isCdp && !SHOW_WINDOW) {
      await sleep(700);
      if (MINIMIZE_ONLY) await minimizeBrowserWindows(PROFILE_DIR).catch(() => {});
      else await hideBrowserWindows(PROFILE_DIR).catch(() => {});
    }

    for (const q of queries) {
      if (totalAdded >= runCap) break;
      const params = new URLSearchParams({ keywords: q, sortBy: '"date_posted"', origin: 'FACETED_SEARCH' });
      const searchUrl = `https://www.linkedin.com/search/results/content/?${params.toString()}`;
      console.log(`[SEARCH] Querying: "${q}"`);

      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
      await sleep(randBetween(2500, 4000));

      const wall = await detectSecurityWall(page);
      if (wall) {
        console.warn(`[ABORTED] ${wall} Stopping immediately for LinkedIn account safety.`);
        break;
      }

      let quietRounds = 0;
      for (let round = 1; round <= MAX_SCROLL_ROUNDS && totalAdded < runCap; round++) {
        const rawPosts = await scrapeVisiblePosts(page);
        let roundNewPosts = 0;
        const batchContacts = [];

        for (const post of rawPosts) {
          const key = post.urn || post.text.slice(0, 80);
          if (!key || seenKeys.has(key)) continue;
          seenKeys.add(key);
          roundNewPosts++;

          const extracted = extractor.fromPost({
            text: post.text,
            authorName: post.authorName,
            postUrl: post.postUrl,
            searchCity: cfg.city,
            skipWords: cfg.skipWords,
            targetRoles: cfg.keywordsOnly ? cfg.roles : [],
          });
          for (const c of extracted) {
            if (totalAdded + batchContacts.length >= runCap) break;
            batchContacts.push(c);
          }
        }

        if (batchContacts.length > 0) {
          const saved = outreachStore.addContacts(DATA_DIR, batchContacts, 'linkedin-scan');
          if (saved.added > 0) {
            totalAdded += saved.added;
            outreachStore.bumpDailyCounter(DATA_DIR, 'linkedin-scan', saved.added);
            for (const rec of saved.records) {
              if (rec.phone) waAdded++;
              else if (rec.email) emailOnlyAdded++;
              console.log(
                `  + [SAVED] ${rec.name || 'Recruiter'} | ${rec.phone ? 'WA:' + rec.phone : ''}${rec.phone && rec.email ? ' · ' : ''}${rec.email ? 'Email:' + rec.email : ''} (${rec.role || cfg.primaryRole})`
              );
            }
          }
        }

        if (totalAdded >= runCap) break;

        quietRounds = roundNewPosts === 0 ? quietRounds + 1 : 0;
        if (quietRounds >= 3) {
          console.log('  [INFO] No additional posts loaded after scrolling — moving on.');
          break;
        }

        await page
          .evaluate(() => {
            window.scrollBy({ top: Math.floor(window.innerHeight * 0.9), behavior: 'smooth' });
            const moreBtn = [...document.querySelectorAll('button')].find((b) =>
              /^(show more results|see more results|load more)$/i.test((b.innerText || '').trim())
            );
            if (moreBtn) moreBtn.click();
          })
          .catch(() => {});

        await sleep(randBetween(3000, 5500));

        const midWall = await detectSecurityWall(page);
        if (midWall) {
          console.warn(`[ABORTED] ${midWall} Stopping immediately for LinkedIn account safety.`);
          totalAdded = runCap;
          break;
        }
      }
    }

    console.log(
      `\n[DONE] LinkedIn scan finished: ${totalAdded} new contact(s) saved (${waAdded} with WhatsApp number, ${emailOnlyAdded} email-only).`
    );
  } catch (err) {
    console.error(`[ERROR] LinkedIn scan failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await session?.close({ keepOwnedTabs: session?.isCdp }).catch(() => {});
  }
})();
