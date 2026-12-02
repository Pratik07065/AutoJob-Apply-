/**
 * WhatsApp Web Outreach Runner — Playwright Automation
 *
 * Designed with strict account-safety guardrails:
 *   - Default mode is DRAFT (--draft): opens web.whatsapp.com/send with tailored message
 *     and attaches your PDF resume, then waits for YOU to press Send.
 *   - Live mode (--live) requires explicit opt-in, enforces a hard ceiling of 15/day,
 *     60-120s randomized pacing between messages, and a 2-failure circuit breaker.
 *
 * Usage:
 *   node whatsapp-sender.js login
 *   node whatsapp-sender.js --draft [--show] [--cdp]
 *   node whatsapp-sender.js --live [--show|--minimize] [--cdp]
 */
const fs = require('fs');
const path = require('path');
const { CV, geminiKey, geminiModel, resumePath } = require('./config');
const { openBrowserSession, parseCdpOptions } = require('./browser-session');
const { hideBrowserWindows, minimizeBrowserWindows } = require('./window-utils');
const extractor = require('./outreach-extractor');
const outreachStore = require('./server/outreach-store');

const CDP_OPTS = parseCdpOptions(process.argv, process.env);
const DATA_DIR = process.env.AA_DATA_DIR ? path.resolve(process.env.AA_DATA_DIR) : __dirname;
const PROFILE_DIR = path.join(DATA_DIR, '.whatsapp-chrome-profile');
const CSV_FILE = path.join(DATA_DIR, 'whatsapp-outreach.csv');

const LOGIN_MODE = process.argv.includes('login');
const LIVE_MODE = process.argv.includes('--live');
const DRAFT_MODE = !LIVE_MODE;
const SHOW_WINDOW = process.argv.includes('--show') || LOGIN_MODE || DRAFT_MODE;
const MINIMIZE_ONLY = process.argv.includes('--minimize') && !DRAFT_MODE;

const MIN_PACE_MS = 60000;
const MAX_PACE_MS = 120000;
const MAX_CONSECUTIVE_FAILURES = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randBetween = (min, max) => Math.floor(min + Math.random() * (max - min));

function readOutreachPayload() {
  if (!process.env.AA_OUTREACH_TASKS_JSON || !fs.existsSync(process.env.AA_OUTREACH_TASKS_JSON)) {
    return { contacts: [], template: '', useAi: true, attachResume: true, dailyLimit: outreachStore.DEFAULT_DAILY_WA, isFollowUp: false };
  }
  const parsed = JSON.parse(fs.readFileSync(process.env.AA_OUTREACH_TASKS_JSON, 'utf8'));
  if (Array.isArray(parsed)) {
    return { contacts: parsed, template: '', useAi: true, attachResume: true, dailyLimit: outreachStore.DEFAULT_DAILY_WA, isFollowUp: false };
  }
  return {
    contacts: Array.isArray(parsed.contacts) ? parsed.contacts : [],
    template: String(parsed.template || ''),
    useAi: parsed.useAi !== false,
    attachResume: parsed.attachResume !== false,
    dailyLimit: outreachStore.clampDailyWaLimit(parsed.dailyLimit),
    isFollowUp: Boolean(parsed.isFollowUp),
  };
}

function logWhatsAppCsv(record) {
  if (!fs.existsSync(CSV_FILE)) {
    const header = ['Date', 'Recruiter', 'Phone', 'Role', 'Company', 'Mode', 'Resume Attached', 'Status', 'Post URL'];
    fs.writeFileSync(CSV_FILE, '\ufeff' + header.map(extractor.sanitizeCsvCell).join(',') + '\n', 'utf8');
  }
  const row = [
    new Date().toLocaleString(),
    record.name || 'Recruiter',
    record.phone || '',
    record.role || '',
    record.company || '',
    record.mode || 'Draft',
    record.resumeAttached ? 'Yes' : 'No',
    record.status || '',
    record.postUrl || '',
  ];
  fs.appendFileSync(CSV_FILE, row.map(extractor.sanitizeCsvCell).join(',') + '\n', 'utf8');
}

function fillSafeTemplate(template, contact, isFollowUp = false) {
  const defaultFollowUp =
    "Hi {firstName}, following up on my earlier message regarding the {role} opening. I'd love to connect if the role is still open. Thanks, {myName}";
  const defaultIntro =
    "Hi {firstName}, I saw your LinkedIn post about the {role} opening{atCompany}. I'm {myName} ({years} exp, {skills}). Sharing my resume for your consideration!";

  const rawTemplate = (template || '').trim() || (isFollowUp ? defaultFollowUp : defaultIntro);
  const fullName = String(contact.name || '').trim();
  const firstName = fullName ? fullName.split(/\s+/)[0] : 'there';
  const role = contact.role || (CV.jobRoles && CV.jobRoles[0]) || CV.currentRole || 'Developer';
  const company = contact.company || '';
  const atCompany = company ? ` at ${company}` : '';
  const topSkills = String(CV.skills || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4)
    .join(', ');

  return rawTemplate
    .replace(/\{firstName\}/gi, firstName)
    .replace(/\{name\}/gi, fullName || 'there')
    .replace(/\{role\}/gi, role)
    .replace(/\{company\}/gi, company || 'your team')
    .replace(/\{atCompany\}/gi, atCompany)
    .replace(/\{myName\}/gi, CV.name || 'Candidate')
    .replace(/\{years\}/gi, CV.yearsOfExperience || 'Fresher')
    .replace(/\{skills\}/gi, topSkills || 'Python & Software Development')
    .trim();
}

async function generateWhatsAppMessage(contact, payload) {
  const fallback = fillSafeTemplate(payload.template, contact, payload.isFollowUp);
  if (!payload.useAi || !geminiKey || payload.isFollowUp) {
    return fallback;
  }

  // Strictly share only public professional background — never secrets, passwords, CTC, or DOB.
  const prompt = `Write a short, polite, human-sounding WhatsApp outreach message (35 to 55 words max) from job applicant "${CV.name}" to recruiter "${contact.name || 'Hiring Manager'}".
Candidate facts:
- Current/Target Role: ${CV.currentRole || 'Software Developer'}
- Experience: ${CV.yearsOfExperience || 'Entry-level'}
- Key Skills: ${CV.skills || 'Python, AI, Backend'}
- Resume Summary: ${(CV.resumeContext || '').slice(0, 800)}

Target Hiring Post Context:
- Role: ${contact.role || 'Developer'}
- Company: ${contact.company || 'Not specified'}
- Post Snippet: "${(contact.snippet || '').slice(0, 220)}"

Rules:
- Greet briefly by first name if known ("Hi <Name>,"), otherwise "Hi there,".
- Mention 2-3 directly relevant skills or 1 concrete project matching their post.
- State clearly that you are sharing your resume below for consideration.
- No emojis spam, no hashtags, no markdown, no ".pdf" mention, no CTC/salary mention.
Return ONLY the plain message text.`;

  const models = [geminiModel, 'gemini-2.0-flash', 'gemini-1.5-flash'].filter(Boolean);
  for (const model of [...new Set(models)]) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(12000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.4, maxOutputTokens: 160 },
          }),
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (text && text.length >= 20 && text.length <= 500) {
        return text;
      }
    } catch (e) {}
  }
  return fallback;
}

async function detectChatState(page, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await page
      .evaluate(() => {
        const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
        const bodyTxt = (document.body?.innerText || '').slice(0, 3000);
        if (
          document.querySelector('canvas[aria-label*="Scan" i], [data-ref] canvas') ||
          /scan (?:the qr|to log in)|steps to log in|use whatsapp on your computer/i.test(bodyTxt)
        ) {
          return 'login';
        }
        const invalidDlg = [...document.querySelectorAll('[role="dialog"], [data-animate-modal-popup="true"]')].find(
          (d) => visible(d) && /invalid|not on whatsapp|isn't on whatsapp|phone number shared via url is invalid/i.test(d.innerText || '')
        );
        if (invalidDlg) return 'invalid';

        const box = [...document.querySelectorAll('footer [contenteditable="true"], div[contenteditable="true"][data-tab="10"]')].find(visible);
        if (box && (box.innerText || box.textContent || '').trim().length > 0) {
          return 'ready';
        }
        return '';
      })
      .catch(() => '');

    if (state) return state;
    await sleep(500);
  }
  return 'timeout';
}

async function waitForComposeEmpty(page, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const empty = await page
      .evaluate(() => {
        const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
        const box = [...document.querySelectorAll('footer [contenteditable="true"], div[contenteditable="true"][data-tab="10"]')].find(visible);
        return Boolean(box && !(box.innerText || box.textContent || '').trim());
      })
      .catch(() => false);
    if (empty) return true;
    await sleep(400);
  }
  return false;
}

async function attachResumeViaPreview(page, filePath) {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, reason: 'Resume file missing' };

  // Strategy 1: Open Attach menu (+) -> set Document file input via Playwright
  const attachSelectors = [
    'footer button[title="Attach"]',
    'footer button[aria-label="Attach"]',
    'footer [data-icon="plus"]',
    'footer [data-icon="attach-menu-plus"]',
    'footer [data-icon="clip"]',
  ];
  for (const sel of attachSelectors) {
    const btn = page.locator(sel).first();
    if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
      await btn.click().catch(() => {});
      await sleep(500);
      break;
    }
  }

  const fileInputs = page.locator('input[type="file"]');
  const inputCount = await fileInputs.count();
  for (let i = 0; i < inputCount; i++) {
    const input = fileInputs.nth(i);
    const accept = (await input.getAttribute('accept')) || '';
    if (accept === '*' || accept.includes('application/pdf') || !accept.includes('image')) {
      await input.setInputFiles(filePath).catch(() => {});
      await sleep(1200);
      const previewReady = await page
        .locator('[role="button"][aria-label^="Send" i]:not(footer *), button[aria-label^="Send" i]:not(footer *), [data-icon="send"]:not(footer *), [data-icon="wds-ic-send-filled"]:not(footer *)')
        .first()
        .isVisible()
        .catch(() => false);
      if (previewReady) return { ok: true };
    }
  }

  // Strategy 2: Synthetic clipboard paste fallback into chat box
  const b64 = fs.readFileSync(filePath).toString('base64');
  const filename = path.basename(filePath);
  const pasted = await page
    .evaluate(
      ({ b64Data, name }) => {
        const bin = atob(b64Data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], name, { type: 'application/pdf' });
        const box = document.querySelector('footer [contenteditable="true"], div[contenteditable="true"][data-tab="10"]');
        if (!box) return false;
        box.focus();
        const dt = new DataTransfer();
        dt.items.add(file);
        box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        return true;
      },
      { b64Data: b64, name: filename }
    )
    .catch(() => false);

  if (pasted) {
    await sleep(1500);
    const previewReady = await page
      .locator('[role="button"][aria-label^="Send" i]:not(footer *), button[aria-label^="Send" i]:not(footer *), [data-icon="send"]:not(footer *), [data-icon="wds-ic-send-filled"]:not(footer *)')
      .first()
      .isVisible()
      .catch(() => false);
    if (previewReady) return { ok: true };
  }

  return { ok: false, reason: 'Could not open WhatsApp document preview' };
}

async function clickPreviewSend(page) {
  const sendLoc = page
    .locator('[role="button"][aria-label^="Send" i]:not(footer *), button[aria-label^="Send" i]:not(footer *), [data-icon="send"]:not(footer *), [data-icon="wds-ic-send-filled"]:not(footer *)')
    .last();
  if ((await sendLoc.count()) === 0) return false;
  await sendLoc.click({ timeout: 5000 }).catch(() => {});

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const stillVisible = await sendLoc.isVisible().catch(() => false);
    if (!stillVisible) return true;
    await sleep(400);
  }
  return false;
}

(async () => {
  if (LOGIN_MODE) {
    console.log('\n[WHATSAPP LOGIN] Launching Chrome for WhatsApp Web QR sign-in...');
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
    await page.goto('https://web.whatsapp.com/', { waitUntil: 'domcontentloaded' });
    console.log('👉 Scan the QR code with WhatsApp on your phone. Once chats load, close the tab/window.');
    await page.waitForEvent('close', { timeout: 0 }).catch(() => {});
    await session.close({ keepOwnedTabs: session.isCdp });
    if (!session.isCdp) console.log('[OK] WhatsApp Web session saved.');
    process.exit(0);
  }

  const payload = readOutreachPayload();
  if (!payload.contacts.length) {
    console.log('No WhatsApp contacts queued. Exiting.');
    process.exit(0);
  }

  const dailyBefore = outreachStore.readDailyCounter(DATA_DIR, 'whatsapp');
  const maxAllowed = Math.min(outreachStore.MAX_DAILY_WA, payload.dailyLimit);
  if (LIVE_MODE && dailyBefore.count >= maxAllowed) {
    console.log(
      `[SAFETY STOP] Daily WhatsApp limit reached (${dailyBefore.count}/${maxAllowed}). Continue tomorrow to prevent number ban.`
    );
    process.exit(0);
  }

  const resumeReady = payload.attachResume && fs.existsSync(resumePath);
  console.log(
    `[WHATSAPP] Starting ${payload.contacts.length} contact(s) in ${DRAFT_MODE ? 'DRAFT & REVIEW (Safe Default)' : `LIVE AUTO-SEND (cap ${maxAllowed}/day)`} mode. Resume: ${resumeReady ? path.basename(resumePath) : 'Off/Missing'}`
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
  let consecutiveFailures = 0;
  let sentCount = 0;

  try {
    session = await openBrowserSession({
      profileDir: PROFILE_DIR,
      useStealth: true,
      useCdp: CDP_OPTS.useCdp,
      cdpUrl: CDP_OPTS.cdpUrl,
      launchOptions,
    });
    const page = await session.acquirePage();

    if (!session.isCdp) {
      if (DRAFT_MODE) await restoreBrowserWindows(PROFILE_DIR).catch(() => {});
      else if (MINIMIZE_ONLY) await minimizeBrowserWindows(PROFILE_DIR).catch(() => {});
      else if (!SHOW_WINDOW) await hideBrowserWindows(PROFILE_DIR).catch(() => {});
    }

    for (let i = 0; i < payload.contacts.length; i++) {
      const contact = payload.contacts[i];
      if (LIVE_MODE) {
        const curr = outreachStore.readDailyCounter(DATA_DIR, 'whatsapp');
        if (curr.count >= maxAllowed) {
          console.log(`[SAFETY STOP] Daily limit (${maxAllowed}) reached mid-run. Stopping cleanly.`);
          break;
        }
      }

      const waPhone = extractor.toWhatsAppPhone(contact.waPhone || contact.phone);
      if (!waPhone) {
        console.log(`[SKIP] Invalid phone number for ${contact.name || contact.id}`);
        continue;
      }

      const msgText = await generateWhatsAppMessage(contact, payload);
      const url = `https://web.whatsapp.com/send?phone=${encodeURIComponent(waPhone)}&text=${encodeURIComponent(msgText)}`;

      console.log(`\n[${i + 1}/${payload.contacts.length}] Opening WhatsApp chat for ${contact.name || 'Recruiter'} (+${waPhone})...`);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });

      const chatState = await detectChatState(page, 45000);
      if (chatState === 'login') {
        console.warn('[AUTH REQUIRED] WhatsApp Web is logged out (QR code shown). Run "WhatsApp Login" first.');
        break;
      }

      if (chatState === 'invalid') {
        console.log(`  [SKIP] Number +${waPhone} is not registered on WhatsApp.`);
        await page.locator('[role="dialog"] button, [data-animate-modal-popup="true"] button').first().click().catch(() => {});
        if (contact.id) {
          try { outreachStore.updateContact(DATA_DIR, contact.id, { waStatus: 'invalid' }); } catch (e) {}
        }
        logWhatsAppCsv({ ...contact, phone: waPhone, mode: LIVE_MODE ? 'Live' : 'Draft', resumeAttached: false, status: 'Invalid Number' });
        continue;
      }

      if (chatState !== 'ready') {
        console.warn(`  [WARN] Chat box did not open in time for +${waPhone}.`);
        consecutiveFailures++;
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          console.warn('[CIRCUIT BREAKER] Stopping after consecutive timeouts to avoid WhatsApp flags.');
          break;
        }
        continue;
      }

      if (DRAFT_MODE) {
        if (contact.id) {
          try { outreachStore.updateContact(DATA_DIR, contact.id, { waStatus: 'drafted' }); } catch (e) {}
        }
        console.log('  [DRAFT READY] Message is pre-filled. Please review and click Send in WhatsApp.');
        const userSent = await waitForComposeEmpty(page, 5 * 60 * 1000);
        let resumeAttached = false;
        if (userSent) {
          if (contact.id) {
            try {
              const patch = payload.isFollowUp ? { waStatus: 'sent', followUpAt: new Date().toISOString() } : { waStatus: 'sent' };
              outreachStore.updateContact(DATA_DIR, contact.id, patch);
            } catch (e) {}
          }
          if (resumeReady) {
            await sleep(900);
            const att = await attachResumeViaPreview(page, resumePath);
            if (att.ok) {
              resumeAttached = true;
              console.log('  [DRAFT RESUME] Resume preview opened — click Send once more to deliver your PDF.');
              await sleep(6000);
            } else {
              console.warn(`  [WARN] Could not attach PDF automatically: ${att.reason}`);
            }
          }
          sentCount++;
          outreachStore.bumpDailyCounter(DATA_DIR, 'whatsapp', 1);
          logWhatsAppCsv({ ...contact, phone: waPhone, mode: 'Draft->UserSent', resumeAttached, status: 'Sent by User' });
        } else {
          logWhatsAppCsv({ ...contact, phone: waPhone, mode: 'Draft', resumeAttached: false, status: 'Draft Left Unsent' });
          console.log('  [TIMEOUT] Draft not sent within 5 minutes; moving to next item.');
        }
        continue;
      }

      // LIVE AUTO-SEND MODE
      await sleep(randBetween(2000, 4000));
      const footerSend = page
        .locator('footer button[aria-label="Send"], footer [data-icon="send"], footer [data-icon="wds-ic-send-filled"]')
        .first();
      if ((await footerSend.count()) === 0) {
        console.warn('  [WARN] Send button not found; skipping.');
        consecutiveFailures++;
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) break;
        continue;
      }

      await footerSend.click({ timeout: 5000 }).catch(() => {});
      const textCleared = await waitForComposeEmpty(page, 12000);
      if (!textCleared) {
        console.warn('  [WARN] Could not confirm text message delivery.');
        consecutiveFailures++;
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          console.warn('[CIRCUIT BREAKER] Stopping after consecutive unconfirmed sends.');
          break;
        }
        continue;
      }

      consecutiveFailures = 0;
      sentCount++;
      outreachStore.bumpDailyCounter(DATA_DIR, 'whatsapp', 1);
      if (contact.id) {
        try {
          const patch = payload.isFollowUp ? { waStatus: 'sent', followUpAt: new Date().toISOString() } : { waStatus: 'sent' };
          outreachStore.updateContact(DATA_DIR, contact.id, patch);
        } catch (e) {}
      }
      console.log('  [OK] Message sent.');

      let resumeSent = false;
      if (resumeReady) {
        await sleep(randBetween(1500, 2600));
        const att = await attachResumeViaPreview(page, resumePath);
        if (att.ok) {
          await sleep(randBetween(1000, 1800));
          resumeSent = await clickPreviewSend(page);
          console.log(resumeSent ? '  [OK] Resume PDF sent.' : '  [WARN] Resume preview Send not confirmed.');
        } else {
          console.warn(`  [WARN] Resume not attached: ${att.reason}`);
        }
      }

      logWhatsAppCsv({
        ...contact,
        phone: waPhone,
        mode: 'Live',
        resumeAttached: resumeSent,
        status: resumeSent ? 'Sent + Resume' : 'Sent (Text Only)',
      });

      if (i < payload.contacts.length - 1) {
        const waitMs = randBetween(MIN_PACE_MS, MAX_PACE_MS);
        console.log(`  [PACE] Waiting ${Math.round(waitMs / 1000)}s before next contact (WhatsApp anti-ban protection)...`);
        await sleep(waitMs);
      }
    }

    console.log(`\n[DONE] WhatsApp Outreach finished. Processed/sent: ${sentCount}. Audit log: whatsapp-outreach.csv`);
  } catch (err) {
    console.error(`[ERROR] WhatsApp runner failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await session?.close({ keepOwnedTabs: session?.isCdp }).catch(() => {});
  }
})();
