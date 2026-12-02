/**
 * Wellfound Auto-Apply — personal data loaded from .env
 * =====================================
 * HOW TO USE:
 * 1. Log in to wellfound.com, open https://wellfound.com/jobs
 *    and set your search filters (role, location, remote, etc.).
 * 2. Open DevTools console (F12 → Console), paste this whole file, press Enter.
 * 3. It runs in DRY_RUN mode first: it fills everything but does NOT press Send.
 *    Watch one or two applications, then re-run with DRY_RUN = false to actually apply.
 *
 * NOTES:
 * - Wellfound changes its HTML often; button/field lookup is text-based to survive
 *   that, but if it stops finding things, update the SELECTORS section.
 * - Optional: put a Google Gemini API key in CONFIG.geminiKey and any question the
 *   built-in answer bank can't match gets answered by Gemini using your CV.
 * - Auto-applying may violate Wellfound's ToS and can get an account rate-limited
 *   or banned — the delays below are deliberately human-ish. Use at your own risk.
 */
(async function wellfoundAutoApply() {
  'use strict';

  // Personal data is injected by the runner from .env (window.__APPLY_CONFIG); nothing PII is hard-coded here.
  const __CFG = (typeof window !== 'undefined' && window.__APPLY_CONFIG) || {};

  // ======================= CONFIG =======================
  const CONFIG = {
    DRY_RUN: true,             // true = fill forms but never click Send. Flip to false when ready.
    MAX_APPLICATIONS: 50,      // stop after this many applications this run (runner overrides with 50/day cap minus today's count)
    // 8-20s tripped Wellfound's DataDome bot-check on Jul 31 — human pace or bust.
    // 50 apps × ~1.5-3 min ≈ 1.5-2.5h, well inside the runner's 100-min window per batch.
    MIN_DELAY_MS: 60000,       // wait between applications (randomized between min/max)
    MAX_DELAY_MS: 150000,
    geminiKey: __CFG.geminiKey || '',   // optional: Gemini API key for unmatched questions
    geminiModel: __CFG.geminiModel || 'gemini-3.5-flash',

    // Job titles to apply to (case-insensitive substring match on the job title)
    TITLE_KEYWORDS: [
      'full stack', 'fullstack', 'full-stack', 'mern', 'backend', 'back end',
      'frontend', 'front end', 'software engineer', 'software developer',
      'web developer', 'ai engineer', 'ai developer', 'ml engineer',
      'react', 'node', 'javascript', 'typescript', 'python', 'mobile',
      'react native', 'sde', 'member of technical staff',
      'platform engineer', 'founding engineer',
    ],
    // Skip jobs whose title contains any of these
    TITLE_BLOCKLIST: [
      'senior', 'principal', 'director', 'manager', 'lead', 'devops',
      'data engineer', 'qa', 'test', 'intern', 'designer', 'sales', 'marketing',
      'teacher', 'trainer', 'tutor', 'instructor', 'coach',
      '.net', 'c#', 'php', 'ruby', 'golang', 'ios', 'android native', 'flutter',
    ],
  };

  // ======================= CV DATA (from .env via the runner) =======================
  const CV = __CFG.CV || {
    name: '', email: '', phone: '', location: '', currentRole: '', company: '', education: '',
    educationStart: '', educationEnd: '', educationFull: '',
    yearsOfExperience: '', yearsNumber: '0', skills: '', jobRoles: [], jobLocations: [], highlights: ['', '', '', '', ''], noticePeriod: '',
    currentCTC: '', expectedCTC: '', currentSalary: '', expectedSalary: '', dob: '', gender: '',
    workAuth: '', github: '', linkedin: '', portfolio: '', links: '', remoteOk: '', relocate: '', startDate: '',
    resumeContext: '',
  };

  if (Array.isArray(CV.jobRoles) && CV.jobRoles.length) {
    const customRoles = CV.jobRoles.map((r) => String(r).trim().toLowerCase()).filter(Boolean);
    CONFIG.TITLE_KEYWORDS = [...new Set([...customRoles, ...CONFIG.TITLE_KEYWORDS])];
    CONFIG.TITLE_BLOCKLIST = CONFIG.TITLE_BLOCKLIST.filter(
      (blk) => !customRoles.some((cr) => cr.includes(blk.toLowerCase()))
    );
  }

  // ============== QUESTION → ANSWER BANK ==============
  // First pattern that matches the question text wins. Answers come from the CV above.
  const QA_BANK = [
    [/((start|begin|commencement)\s*date.*(college|course|degree|education|b\.?e|b\.?tech|university|school)|(college|course|degree|education|b\.?e|b\.?tech)\s*(start|joining)\s*date|course start|education start)/i, CV.educationStart],
    [/((end|completion|passing)\s*date.*(college|course|degree|education|b\.?e|b\.?tech|university|school)|(graduation|degree|course|college|education)\s*(end\s*date|completion\s*date|passing\s*date|passing\s*year)|graduation\s*date|passing\s*(year|date)|completion\s*date|course end|education end)/i, CV.educationEnd],
    [/company name|current (company|employer)|organi[sz]ation/i, CV.company || 'Fresher / Recent Graduate'],
    [/years? of (work |professional )?experience|how (long|many years)/i,
      `I have ${CV.yearsOfExperience}. Hands-on with ${CV.skills.split(',').slice(0, 8).join(', ')}.`],
    [/notice period|when can you (start|join)|start date|joining/i,
      `${CV.startDate}`],
    [/current .{0,15}(ctc|salary|compensation)/i, CV.currentSalary],
    [/(expected|desired) .{0,15}(ctc|salary|compensation|pay)|salary expectation/i, CV.expectedSalary],
    [/remote|work from home|wfh/i, CV.remoteOk],
    [/reloc|move to|shift to|based out of|work from (our )?office|on-?site/i, CV.relocate],
    [/visa|sponsorship|work authorization|legally authorized|right to work|citizen/i, CV.workAuth],
    [/where are you .{0,15}(based|located)|current location|city/i, CV.location],
    [/\blinkedin\b/i, CV.linkedin],
    [/\bgithub\b/i, CV.github],
    [/portfolio|personal website/i, CV.portfolio],
    [/linkedin|github|portfolio|website|link/i, CV.links],
    [/why (do you want|are you interested|this role|this company|us|join)/i,
      `I am ${CV.currentRole || 'a software developer'} skilled in ${(CV.skills || '').split(',').slice(0, 8).join(', ')}. ${CV.highlights[0] || ''}`],
    [/tell (us|me) about yourself|introduce yourself|about you/i,
      [`I'm ${CV.name}, ${CV.currentRole}.`, CV.highlights[0], CV.highlights[1]].filter(Boolean).join(' ')],
    [/(biggest|proudest|favorite) (project|achievement|accomplishment)|worked on/i,
      `${CV.highlights[0] || ''}`.trim()],
    [/react|frontend|front-end|node|backend|back-end|api|\b(ai|llm|ml|machine learning|genai|langchain|python)\b/i,
      `My hands-on skills include ${CV.skills}. ${CV.highlights[0] || ''}`.trim()],
    [/education|degree|university|college/i, CV.educationFull || CV.education],
    [/phone|contact number|mobile/i, CV.phone],
    [/e-?mail/i, CV.email],
    [/your name|full name|\bname\b/i, CV.name],
  ];

  const GENERIC_ANSWER =
    `I'm ${CV.name}, ${CV.currentRole}. ` + CV.highlights.slice(0, 2).filter(Boolean).join('; ');

  // ============== COVER LETTER (per-job: company + title filled in) ==============
  function coverLetter(company, title) {
    return `${CV.name}
${CV.phone} · ${CV.email}
${CV.linkedin} · ${CV.github} · ${CV.portfolio}

Dear ${company ? company + ' team' : 'Hiring Manager'},

I'd like to apply for the ${title || 'Full Stack Developer'} position at ${company || 'your company'}.

I'm currently ${CV.currentRole || 'a software developer'}, working daily with ${CV.skills.split(',').slice(0, 8).join(',').trim()}. A recent example of my work: ${CV.highlights[0] || 'shipping production features end to end'}.

${CV.highlights[1] ? CV.highlights[1] + '.' : ''}${CV.highlights[2] ? ' ' + CV.highlights[2] + '.' : ''}

I'm interested in this role because the ${title || 'Full Stack Developer'} role matches the stack I work in every day, and I'd get to own features end to end${company ? ' at ' + company : ''}. Happy to walk through any of the above if it's useful.

Thank you for your time.

Sincerely,
${CV.name}`;
  }

  // ======================= HELPERS =======================
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const humanDelay = () => sleep(CONFIG.MIN_DELAY_MS + Math.random() * (CONFIG.MAX_DELAY_MS - CONFIG.MIN_DELAY_MS));
  const log = (...a) => console.log('%c[auto-apply]', 'color:#0a84ff;font-weight:bold', ...a);

  // React-controlled inputs ignore plain .value writes — use the native setter + input event.
  function setValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT' ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function labelTextOf(el) {
    return (
      el.closest('label')?.textContent ||
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent) ||
      el.closest('div')?.previousElementSibling?.textContent ||
      el.parentElement?.textContent || ''
    ).trim();
  }

  function visible(el) {
    // getClientRects, not offsetParent — offsetParent is null for position:fixed
    // elements (modal footers), which made real Send buttons look invisible
    return el && el.getClientRects().length > 0 && !el.disabled;
  }

  // Job cards concatenate title + location + salary + "Posted 3 weeks ago" etc.
  // into one string — keep only the actual title part.
  function cleanTitle(raw) {
    return (raw || '')
      .replace(/\s+/g, ' ')
      .split(/remote only|on-?site|hybrid|₹|\$\d|€|posted \d|recruiter|•|\d+\s?(?:weeks?|days?|months?|hours?)\s?ago/i)[0]
      .replace(/\(?\s*remote\s*\)?$/i, '')
      .replace(/[\s\-–—|(,/]+$/g, '')
      .trim();
  }

  // Company name from the opened job pane. Falls back to '' (letter then says
  // "Hi there team" / "your team") rather than a wrong heading like "About the job".
  function getCompany() {
    // 2026 UI: the apply panel header reads "Apply to <Company>"
    const panelHeader = [...document.querySelectorAll('h1, h2, h3, div')]
      .map((e) => (e.children.length === 0 ? e.textContent.trim() : ''))
      .find((t) => /^apply to .{2,60}$/i.test(t));
    if (panelHeader) return panelHeader.replace(/^apply to /i, '').trim();
    const el =
      document.querySelector('a[href^="/company/"] h2') ||
      document.querySelector('[data-test="StartupHeader"] h1') ||
      document.querySelector('a[href^="/company/"]');
    let name = (el?.textContent || '').split('\n')[0].replace(/\s+/g, ' ').trim();
    // Reject obvious non-names (section headings, buttons, follower counts)
    if (/about the job|about us|apply|jobs|follow|save|^$/i.test(name) || name.split(' ').length > 6) name = '';
    return name;
  }

  function findButtonByText(root, regex) {
    return [...root.querySelectorAll('button, a[role="button"], [type="submit"]')]
      .find((b) => visible(b) && regex.test(b.textContent.trim()));
  }

  async function waitFor(fn, timeoutMs = 8000, pollMs = 300) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const res = fn();
      if (res) return res;
      await sleep(pollMs);
    }
    return null;
  }

  async function answerQuestion(questionText) {
    for (const [pattern, answer] of QA_BANK) {
      if (pattern.test(questionText) && String(answer || '').trim()) return String(answer);
    }
    if (CONFIG.geminiKey) {
      const { resumeContext, ...cvMeta } = CV;
      const ctxText = `My CV Profile:\n${JSON.stringify(cvMeta)}${resumeContext ? `\n\nFull Resume Text:\n${resumeContext}` : ''}`;
      const models = [CONFIG.geminiModel, 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
      for (const model of [...new Set(models.filter(Boolean))]) {
        try {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${CONFIG.geminiKey}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{
                  parts: [{
                    text:
                      `You are answering a job application question on my behalf. Use ONLY facts from my CV and Resume Text below. NEVER invent fake dates, companies, or experience. Answer in first person, 1-3 sentences, professional, no markdown.\n\n${ctxText}\n\nQuestion: ${questionText}`
                  }]
                }],
                generationConfig: { maxOutputTokens: 400, temperature: 0.1 },
              }),
            }
          );
          if (!res.ok) continue;
          const data = await res.json();
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) return text;
        } catch (e) { }
      }
      log('  ⚠ Gemini unavailable/failed for:', questionText.slice(0, 50));
    }
    if (/about yourself|introduce|why.*(role|company|hire|join)|cover|summary|project|anything else/i.test(questionText)) {
      return GENERIC_ANSWER;
    }
    return '';
  }

  // ======================= SELECTORS (edit here if Wellfound changes) =======================
  const SELECTORS = {
    // job cards in the search results list — Wellfound uses div[data-test] attrs on job listings
    jobCards: '[data-test="StartupResult"] a[href*="/jobs/"], a[href^="/jobs/"][class]',
    // ONLY [role="dialog"]. '[class*="modal" i]' also matched <html class="Modal__open">
    // and <body class="... Modal__open">, i.e. the whole page — every field lookup then
    // scanned the entire document (it "answered" the sidebar's remote-preference radios)
    // and the first ^apply$ button it found belonged to a DIFFERENT job card.
    // Verified against the live DOM 2026-08-12.
    modal: '[role="dialog"]',
    applyButtonText: /^apply$/i,
    // The real submit is "Send application", and it only exists AFTER the page-level
    // "Apply" button opens the dialog. '^apply$' here was the whole bug: the script
    // clicked the button that merely OPENS the form and logged "application sent".
    sendButtonText: /^send application$|^send$|^submit application$/i,
    alreadyApplied: /applied/i,
  };

  // The apply dialog: a [role="dialog"] holding a <form> with the "Send application" button.
  const applyDialog = () =>
    [...document.querySelectorAll(SELECTORS.modal)]
      .filter(visible)
      .find((d) => findButtonByText(d, SELECTORS.sendButtonText) ||
        [...d.querySelectorAll('button')].some((b) => SELECTORS.sendButtonText.test(b.textContent.trim())));

  // Pick the "Apply" button that belongs to THIS job. Several cards render their own
  // "Apply", so the first match on the page is usually someone else's job (verified:
  // clicking blindly opened job 4547666 while 4546264 was the one opened). Rule: walk up
  // to the first ancestor that contains job links, and require every one of them to be ours.
  function findApplyButtonFor(href) {
    const slug = ((href || '').match(/\/jobs\/\d+[^?#]*/) || [])[0];
    if (!slug) return null;
    const buttons = [...document.querySelectorAll('button, a[role="button"]')]
      .filter((b) => visible(b) && SELECTORS.applyButtonText.test(b.textContent.trim()));
    // Standalone job page (/jobs/<id>-slug): role/location search pages do a FULL
    // navigation instead of opening the SPA overlay, so we land here. The whole page
    // is this one job — every Apply on it is ours, no card scoping needed. (The
    // card rule below rejects them: their ancestors also list 10 "similar jobs".)
    if (location.pathname.startsWith(slug.split('?')[0])) {
      return buttons[0] ||
        [...document.querySelectorAll('button, a[role="button"]')]
          .find((b) => visible(b) && /^apply now$/i.test(b.textContent.trim())) || null;
    }
    for (const b of buttons) {
      for (let e = b.parentElement; e && e !== document.body; e = e.parentElement) {
        const jobLinks = [...e.querySelectorAll('a[href*="/jobs/"]')]
          .map((a) => a.getAttribute('href') || '')
          .filter((h) => /\/jobs\/\d/.test(h));
        if (!jobLinks.length) continue;
        if (jobLinks.every((h) => h.startsWith(slug))) return b;
        break; // this ancestor mixes in other jobs → not a card-scoped Apply
      }
    }
    return null;
  }

  // ======================= APPLY TO ONE JOB (inside opened modal/pane) =======================
  async function fillAndSubmit(company, title, href) {
    // Opening the job card only shows the job pane — the apply form does not exist yet.
    // Click this job's own "Apply" button to open the dialog that holds the real form.
    // A dialog left open here belongs to the PREVIOUS job (its close click missed).
    // Reusing it would submit this job's cover letter to that job — always start clean.
    const stale = applyDialog();
    if (stale) {
      log('  ⚠ stale apply dialog from the previous job — closing it first');
      findButtonByText(stale, /^cancel$|close/i)?.click();
      stale.querySelector('[aria-label="Close"]')?.click();
      await waitFor(() => !applyDialog(), 5000);
    }
    const openBtn = findApplyButtonFor(href);
    if (!openBtn) {
      log('  ⚠ no Apply button found for this job — skipping (not counting as sent)');
      return false;
    }
    openBtn.scrollIntoView({ block: 'center' });
    await sleep(400);
    openBtn.click();
    const modal = await waitFor(applyDialog, 15000);
    if (!modal) {
      log('  ⚠ apply dialog never opened — skipping (not counting as sent)');
      return false;
    }
    const scope = modal;

    // Location-gated job ("X is not accepting applications from your current location…")
    // → Send is disabled, nothing we fill changes that. Skip immediately.
    if (/not accepting applications from your (current )?location/i.test(scope.textContent)) {
      log('  🚫 location-blocked by company — skipping');
      findButtonByText(scope, /close|cancel|×/i)?.click();
      scope.querySelector('[aria-label="Close"]')?.click();
      return false;
    }

    // 1. Cover letter: the big textarea ("What interests you about working for this company?")
    const textareas = [...scope.querySelectorAll('textarea')].filter(visible);
    if (textareas.length) {
      setValue(textareas[0], coverLetter(company, title));
      log('  ✍ cover letter filled');
    }

    // 2. Any extra question textareas/inputs — find their label text and answer from CV
    const extraFields = [
      ...textareas.slice(1),
      ...[...scope.querySelectorAll('input[type="text"]:not([value])')].filter(visible),
    ];
    for (const field of extraFields) {
      const label = labelTextOf(field);
      if (/search/i.test(label)) continue; // page search box, not an application question
      const answer = await answerQuestion(label);
      if (!answer) { log(`  ⏭ unknown question skipped (no dummy fill): "${label.slice(0, 50)}"`); continue; }
      const required = field.required || field.getAttribute('aria-required') === 'true' || /\*/.test(label);
      if (answer === GENERIC_ANSWER && !required) { log(`  ⏭ optional unknown question skipped: "${label.slice(0, 50)}"`); continue; }
      setValue(field, answer);
      log(`  ✍ answered: "${label.slice(0, 60)}..."`);
    }

    // 3a. Wellfound location-mismatch prompt:
    // "This job does not support the locations on your profile. … I am currently in… / I can relocate to…"
    // → pick "I can relocate to…", open its dropdown, choose the offered location.
    if (/does not support the locations|update your location preferences/i.test(scope.textContent)) {
      const relocateChoice = [...scope.querySelectorAll('label, [role="radio"], button, div')]
        .filter(visible)
        .find((el) => /i can relocate/i.test(el.textContent) && el.textContent.length < 80);
      if (relocateChoice) {
        relocateChoice.click();
        log('  📍 chose "I can relocate to…"');
        await sleep(800);

        // The location picker next to it: native <select> or custom combobox
        const nativeSel = [...scope.querySelectorAll('select')].filter(visible).pop();
        const combo = [...scope.querySelectorAll('[role="combobox"], input[id*="react-select" i], [class*="select" i] input')]
          .filter(visible).pop();

        if (nativeSel) {
          const opts = [...nativeSel.options].filter((o) => o.value && !/select|choose/i.test(o.text));
          if (opts.length) { setValue(nativeSel, opts[0].value); log(`  📍 location: ${opts[0].text.trim()}`); }
        } else if (combo) {
          combo.focus();
          combo.click();
          await sleep(600);
          // options render in a portal, so search the whole document
          const opt = await waitFor(
            () => [...document.querySelectorAll('[role="option"], [id*="option" i], [class*="option" i]')].find(visible),
            3000
          );
          if (opt) { opt.click(); log(`  📍 location: ${opt.textContent.trim().slice(0, 40)}`); }
          else {
            // fallback: keyboard-select the first suggestion
            for (const key of ['ArrowDown', 'Enter']) {
              combo.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
              await sleep(300);
            }
            log('  📍 location picked via keyboard fallback');
          }
        } else {
          log('  ⚠ relocate chosen but no location dropdown found');
        }
        await sleep(500);
      }
    }

    // 3b. Dropdowns (native + custom comboboxes) / radios (native + hidden + ARIA) / checkboxes
    const YES = /yes|willing|open to|agree|relocat|remote|immediat|i am able|i can/i;
    const NO_PLACEHOLDER = /^(?:--\s*)?(?:select|choose|pick|none|please\s+select|make\s+a\s+selection|click\s+here)(?:\s+an?\s+option|\s+one)?[\s.\-:]*$/i;
    const radioInteractive = (r) => {
      if (!r || r.disabled) return false;
      if (visible(r)) return true;
      const lbl = r.closest('label') || (r.id ? document.querySelector(`label[for="${r.id}"]`) : null);
      return Boolean(visible(lbl) || visible(r.parentElement));
    };
    const clickRadio = (r) => {
      const lbl = r.closest('label') || (r.id ? document.querySelector(`label[for="${r.id}"]`) : null);
      if (visible(lbl) && !visible(r)) lbl.click();
      else {
        r.click();
        if (!r.checked && lbl) lbl.click();
      }
      if (!r.checked) {
        r.checked = true;
        r.dispatchEvent(new Event('input', { bubbles: true }));
        r.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };
    const pickChoice = async (opts, qLabel) => {
      const valid = opts.filter((t) => t && !NO_PLACEHOLDER.test(t));
      if (!valid.length) return '';
      const qLow = String(qLabel || '').toLowerCase();
      if (/disability|disabled|veteran|criminal|felony/i.test(qLow)) {
        const noOpt = valid.find((o) => /^(?:no\b|none|not )/i.test(o));
        if (noOpt) return noOpt;
      }
      if (/gender|^sex\b/i.test(qLow) && CV.gender) {
        const gOpt = valid.find((o) => o.toLowerCase() === String(CV.gender).trim().toLowerCase());
        if (gOpt) return gOpt;
      }
      const yesOpt = valid.find((o) => YES.test(o));
      if (yesOpt) return yesOpt;
      const city = String(CV.location || '').split(',')[0].trim().toLowerCase();
      const cityOpt = city ? valid.find((o) => o.toLowerCase().includes(city)) : '';
      if (cityOpt) return cityOpt;
      const ans = await answerQuestion(qLabel, valid);
      if (ans) {
        const clean = ans.replace(/^["'`]+|["'`]+$/g, '').trim().toLowerCase();
        const found = valid.find((o) => o.toLowerCase() === clean || o.toLowerCase().includes(clean) || clean.includes(o.toLowerCase()));
        if (found) return found;
      }
      return valid[0];
    };

    for (const sel of [...scope.querySelectorAll('select')].filter(visible)) {
      const cur = sel.selectedOptions?.[0]?.text?.trim() || '';
      if (sel.value && !NO_PLACEHOLDER.test(cur)) continue;
      const opts = [...sel.options].filter((o) => o.value && !NO_PLACEHOLDER.test(o.text.trim()));
      if (!opts.length) continue;
      const label = labelTextOf(sel);
      const chosenText = await pickChoice(opts.map((o) => o.text.trim()), label);
      const pick = opts.find((o) => o.text.trim() === chosenText) || opts[0];
      setValue(sel, pick.value);
      sel.dispatchEvent(new Event('blur', { bubbles: true }));
      log(`  ☑ selected "${pick.text.trim()}" for "${label.slice(0, 50)}"`);
    }

    // Custom React-Select / ARIA combobox / listbox dropdowns in the application panel
    for (const dd of [...scope.querySelectorAll('[role="combobox"]:not(select), button[aria-haspopup="listbox"], [aria-haspopup="listbox"]:not(select), [class*="select__control" i]')].filter(visible)) {
      const cur = (dd.value || dd.textContent || '').trim();
      if (cur && !NO_PLACEHOLDER.test(cur)) continue;
      const label = labelTextOf(dd);
      if (/search/i.test(label) && !/location|city|country|role/i.test(label)) continue;
      dd.focus();
      dd.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      dd.click();
      const optEls = await waitFor(() => {
        const found = [...document.querySelectorAll('[role="option"], [role="listbox"] li, [id*="option" i], [class*="select__option" i]')].filter((el) => {
          if (!visible(el)) return false;
          const t = el.textContent.trim();
          return t && !NO_PLACEHOLDER.test(t);
        });
        return found.length ? found : null;
      }, 1800, 200);
      if (optEls && optEls.length) {
        const chosenText = await pickChoice(optEls.map((e) => e.textContent.replace(/\s+/g, ' ').trim()), label);
        const opt = optEls.find((e) => e.textContent.replace(/\s+/g, ' ').trim() === chosenText) || optEls[0];
        opt.scrollIntoView({ block: 'nearest' });
        opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        opt.click();
        log(`  ☑ dropdown "${opt.textContent.trim().slice(0, 40)}" for "${label.slice(0, 40)}"`);
        await sleep(300);
      } else {
        dd.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
    }

    const radioGroups = {};
    let anonRadioIdx = 0;
    for (const r of [...scope.querySelectorAll('input[type="radio"]')].filter(radioInteractive)) {
      const key = r.name || r.closest('fieldset, [role="radiogroup"]')?.id || `anon_${++anonRadioIdx}`;
      (radioGroups[key] ||= []).push(r);
    }
    for (const group of Object.values(radioGroups)) {
      if (group.some((r) => r.checked)) continue;
      const groupCtx = (group[0].closest('fieldset, [role="radiogroup"]')?.textContent || group.map((r) => labelTextOf(r)).join(' ')).slice(0, 200);
      let pick = null;
      if (/gender|^sex\b/i.test(groupCtx)) {
        pick = group.find((r) => { const l = labelTextOf(r); return /male/i.test(l) && !/female/i.test(l); });
      } else if (/disability|disabled/i.test(groupCtx)) {
        pick = group.find((r) => /no disability|not disabled|^no\b|none/i.test(labelTextOf(r)));
      }
      if (!pick) {
        const chosen = await pickChoice(group.map((r) => labelTextOf(r)), groupCtx);
        pick = group.find((r) => labelTextOf(r) === chosen) || group.find((r) => YES.test(labelTextOf(r))) || group[0];
      }
      clickRadio(pick);
      log(`  ☑ radio "${labelTextOf(pick).slice(0, 50)}"`);
    }

    for (const rg of [...scope.querySelectorAll('[role="radiogroup"]')].filter(visible)) {
      if (rg.querySelector('input[type="radio"]')) continue;
      const items = [...rg.querySelectorAll('[role="radio"]')].filter(visible);
      if (!items.length || items.some((el) => el.getAttribute('aria-checked') === 'true')) continue;
      const chosen = await pickChoice(items.map((el) => el.textContent.replace(/\s+/g, ' ').trim()), rg.textContent.slice(0, 180));
      const pick = items.find((el) => el.textContent.replace(/\s+/g, ' ').trim() === chosen) || items[0];
      pick.click();
      log(`  ☑ aria-radio "${pick.textContent.trim().slice(0, 50)}"`);
    }

    for (const cb of [...scope.querySelectorAll('input[type="checkbox"]')].filter(visible)) {
      const own = labelTextOf(cb);
      // Question text around the checkbox group (fieldset legend or nearby container)
      const groupText = (cb.closest('fieldset')?.querySelector('legend')?.textContent ||
        cb.closest('fieldset, [role="group"]')?.textContent || '').trim();
      const isLocationQuestion = /relocat|locat|city|office|work from|based in|move to/i.test(groupText);
      // Tick if: it's an agree/authorize/relocate box, OR it belongs to a location
      // question — any city the job lists is fine, I'll relocate there.
      // Still never blind-check unrelated boxes (newsletters etc.).
      if (!cb.checked &&
        (isLocationQuestion || /relocat|agree|confirm|authoriz|terms|acknowledge|remote/i.test(own))) {
        cb.click();
        log(`  ☑ checked "${own.slice(0, 50)}"`);
      }
    }

    // 4. Send — poll for it, the modal sometimes renders the button late
    const sendBtn = await waitFor(() => findButtonByText(scope, SELECTORS.sendButtonText), 12000);
    if (!sendBtn) {
      // tell "button exists but disabled" (blocked application) apart from "selector miss"
      const disabledBtn = [...scope.querySelectorAll('button, [type="submit"]')]
        .find((b) => SELECTORS.sendButtonText.test(b.textContent.trim()) && b.disabled);
      log(disabledBtn
        ? '  🚫 Send button is disabled (application blocked) — skipping'
        : '  ⚠ no Send button found after waiting — skipping');
      findButtonByText(scope, /close|cancel|×/i)?.click();
      scope.querySelector('[aria-label="Close"]')?.click();
      return false;
    }
    if (CONFIG.DRY_RUN) {
      log('  🔍 DRY_RUN — would click:', sendBtn.textContent.trim());
      // close the modal so the loop can continue
      findButtonByText(scope, /close|cancel|×/i)?.click();
      scope.querySelector('[aria-label="Close"]')?.click();
      return true;
    }
    sendBtn.click();

    // VERIFY. A click is not a submission: the old code logged "sent" here and moved on,
    // which is how 54 phantom applications got recorded on 2026-08-12 while Wellfound's
    // Applied tab still showed Jul 31. Only a dialog that actually closes counts.
    const closed = await waitFor(() => !applyDialog(), 25000);
    if (!closed) {
      const err = (scope.innerText.match(/.*(required|error|please|invalid|try again).*/i) || [''])[0].trim().slice(0, 120);
      log(`  ❌ submit did NOT go through — dialog still open${err ? ` | ${err}` : ''} — NOT counted`);
      findButtonByText(scope, /^cancel$|close/i)?.click();
      return false;
    }
    // Extra (non-blocking) confirmation: the card usually flips to an "Applied" stamp.
    const stamped = await waitFor(
      () => [...document.querySelectorAll('button, span, div')]
        .some((e) => e.children.length === 0 && /^applied$/i.test(e.textContent.trim())),
      6000
    );
    log(`  ✅ application sent (dialog closed${stamped ? ', "Applied" stamp confirmed' : ', no stamp seen'})`);
    return true;
  }

  // ======================= MAIN LOOP =======================
  const titleOk = (t) => {
    const lower = t.toLowerCase();
    return CONFIG.TITLE_KEYWORDS.some((k) => lower.includes(k)) &&
      !CONFIG.TITLE_BLOCKLIST.some((k) => lower.includes(k));
  };

  // 2026 UI: job cards no longer carry an Apply button. Clicking the job link opens
  // an SPA overlay (URL gains ?job_listing_slug=…) with the "Apply to <Company>"
  // panel — a client-side route change, so this pasted script keeps running.
  function findJobRows() {
    const rows = [];
    for (const a of document.querySelectorAll('a[href*="/jobs/"]')) {
      // real job links look like /jobs/4491644-some-slug (nav "Jobs" link has no id)
      if (!/\/jobs\/\d/.test(a.getAttribute('href') || '')) continue;
      if (!visible(a) || a.textContent.trim().length < 4) continue;
      let row = a.closest('div');
      for (let i = 0; i < 5 && row && row.textContent.trim().length < 60; i++) row = row.parentElement;
      row = row || a.parentElement;
      // already applied? the card shows an "Applied" stamp
      if (SELECTORS.alreadyApplied.test([...row.querySelectorAll('button, span')].map((e) => e.textContent.trim()).find((t) => /^applied$/i.test(t)) || '')) continue;
      // only fresh jobs: skip anything posted more than 14 days ago (cards without a
      // "posted X ago" stamp are kept — wellfound delists stale jobs anyway)
      const posted = row.textContent.match(/posted (?:about )?(\d+)\+? ?(day|week|month)s? ago/i);
      if (posted) {
        const n = +posted[1];
        const unit = posted[2].toLowerCase();
        const days = unit === 'day' ? n : unit === 'week' ? n * 7 : n * 30;
        if (days > 14) continue;
      }
      const company = (row.querySelector('img[alt*="logo" i]')?.alt || '')
        .replace(/company logo/i, '').trim();
      const salary = (row.textContent.match(/(?:₹|\$|€)\s?[\d.,k]+\s?(?:[–-]\s?(?:₹|\$|€)?\s?[\d.,k]+)?k?/i) || [''])[0].trim();
      rows.push({ href: a.href, title: cleanTitle(a.textContent), company, salary, linkEl: a });
    }
    return rows;
  }

  // When the current page runs out of matching jobs, hop to these Wellfound
  // search pages (remote + all-location role pages). Navigation uses Wellfound's
  // own Next.js router (window.next.router) — a client-side route change, so
  // this pasted script KEEPS RUNNING across pages. A bad/404 slug just yields
  // zero jobs and we move on to the next one.
  // Measured 2026-08-12 (jobs found / matching this CV's filters, all SPA-navigable):
  //   /jobs                              19 / 7   ← NOT infinite scroll: dead-stops at 19
  //   /role/l/software-engineer/india    37 / 24
  //   /role/r/software-engineer          34 / 22
  //   /role/r/backend-engineer           44 / 20
  //   /role/r/full-stack-engineer        27 / 20
  //   /role/r/frontend-engineer          27 / 15
  //   /role/r/mobile-engineer            32 / 10
  // The old "/role/* renders empty when logged in" note is stale — those pages are
  // now the bulk of the inventory, and /jobs alone caps the run at ~7 applications.
  // '/location/india' stays out: job clicks there are FULL navigations, not SPA.
  const SEARCH_PAGES = [
    '/jobs',
    '/role/l/software-engineer/india',
    '/role/r/software-engineer',
    '/role/r/backend-engineer',
    '/role/r/full-stack-engineer',
    '/role/r/frontend-engineer',
    '/role/r/mobile-engineer',
  ];
  // after a full page load onto one of the search pages, resume from the NEXT one —
  // restarting at 0 would reload the same page forever
  let searchIdx = SEARCH_PAGES.indexOf(location.pathname) + 1;

  async function goToNextSearchPage() {
    if (searchIdx >= SEARCH_PAGES.length) return false;
    const url = SEARCH_PAGES[searchIdx++];
    log(`🌐 Moving to next search page: ${url}`);
    if (window.next?.router?.push) {
      window.next.router.push(url);
    } else {
      log('⚠ SPA router not found — doing a full page load. PASTE THE SCRIPT AGAIN after the page loads to continue.');
      location.href = url;
      return false; // script dies on full reload; user re-pastes
    }
    await sleep(6000); // let the new results render
    window.scrollTo(0, 400);
    return true;
  }

  let applied = 0;
  // Role/location search pages navigate away instead of opening the overlay, so this
  // script is re-injected constantly. An in-memory `seen` resets each time, which made
  // it re-open the same location-blocked job every cycle and never reach job #3.
  // Keep it in localStorage (per day) so a re-injected run resumes where it left off.
  // Namespaced by mode. markSeen() runs whether or not this is a dry run, so with a
  // single key every job a dry run walked was skipped by later live runs — the same
  // way the naukri script locked 49 live jobs out of reach.
  const SEEN_KEY = CONFIG.DRY_RUN ? 'wfAutoApplySeen:dry' : 'wfAutoApplySeen';
  const today = new Date().toDateString();
  // The runner (Node) passes in every job already opened this run — page storage alone
  // is not enough: wellfound's role/job pages don't see the /jobs feed's localStorage
  // across navigations, so the stored list kept collapsing back to one entry.
  const seen = (() => {
    const fromRunner = Array.isArray(__CFG.seen) ? __CFG.seen : [];
    try {
      const s = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}');
      return new Set([...fromRunner, ...(s.day === today ? s.hrefs || [] : [])]);
    } catch (e) { return new Set(fromRunner); }
  })();
  // job.href is absolute, location.pathname is not — key both on the /jobs/<id>-slug part
  // Numeric job id only, on both sides of the comparison: the runner seeds ids read
  // from the applied list (/jobs/4662968) while feed links carry the title too
  // (/jobs/4662968-software-engineer), and a full-slug key never matched those.
  const slugOf = (h) => { const m = (h || '').match(/\/jobs\/(\d+)/); return m ? '/jobs/' + m[1] : (h || ''); };
  // Merge with whatever is already stored instead of overwriting: two script instances
  // overlap across a navigation, and a blind write from the older one wiped the newer
  // one's entries (storage went back to 1 job after 2 had been tried).
  const markSeen = (href) => {
    seen.add(slugOf(href));
    try {
      const cur = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}');
      const all = new Set(cur.day === today ? cur.hrefs || [] : []);
      for (const s of seen) all.add(s);
      localStorage.setItem(SEEN_KEY, JSON.stringify({ day: today, hrefs: [...all].slice(-800) }));
    } catch (e) { }
  };
  if (seen.size) log(`(resuming — ${seen.size} jobs already tried today)`);

  log(`Starting. DRY_RUN=${CONFIG.DRY_RUN}, max=${CONFIG.MAX_APPLICATIONS}`);
  log('Tip: keep this tab focused and do not navigate away.');
  await sleep(5000); // job cards render after load — don't declare the page empty too early

  // Landed directly on a job page? That means a search page navigated instead of
  // opening the overlay (role/* pages do this) and the runner re-injected us here.
  // Apply to this one job, then go back to the feed — do NOT start clicking the
  // "similar jobs" links on this page, that is how the 2026-08-06 wandering loop began.
  const onJobPage = location.pathname.match(/^\/jobs\/\d+[^?#]*/);
  if (onJobPage) {
    markSeen(onJobPage[0]); // never re-open this job after we return to the feed
    const title = cleanTitle(document.querySelector('h1')?.textContent || document.title);
    if (titleOk(title)) {
      log(`▶ Applying (job page): ${title} | ${location.pathname}`);
      if (await fillAndSubmit(getCompany(), title, onJobPage[0])) applied++;
    } else {
      log(`⏭ job page "${title}" does not match the title filters — skipping`);
    }
    log('↩ returning to the jobs feed');
    if (window.next?.router?.push) window.next.router.push('/jobs'); else location.href = '/jobs';
    return; // the feed load re-injects a fresh run
  }

  while (applied < CONFIG.MAX_APPLICATIONS) {
    const allRows = findJobRows();
    const jobs = allRows.filter((j) => !seen.has(slugOf(j.href)) && titleOk(j.title));

    if (!jobs.length) {
      // Diagnostics so failures are debuggable from the console output
      log(`(this page: ${allRows.length} job cards found, 0 match filters` +
        (allRows.length ? ` — sample titles: ${allRows.slice(0, 3).map((j) => `"${j.title}"`).join(', ')}` : '') + ')');

      // Try to load more results on this page first
      const more = findButtonByText(document, /load more|show more/i); // "next" is too generic — could hit a form's Next button
      if (more) { more.click(); await sleep(3000); continue; }
      // infinite-scroll feed: keep scrolling — new cards load in batches
      let grew = false;
      for (let s = 0; s < 6 && !grew; s++) {
        window.scrollTo(0, document.body.scrollHeight);
        await sleep(3000);
        grew = findJobRows().some((j) => !seen.has(slugOf(j.href)) && titleOk(j.title));
      }
      if (grew) continue;

      // Page exhausted → search globally across role pages
      if (await goToNextSearchPage()) continue;
      log('All search pages exhausted. Done.');
      break;
    }

    const job = jobs[0];
    markSeen(job.href);
    log(`▶ Applying: ${job.title} @ ${job.company || '?'} | ${job.href} | ${job.salary || ''}`);
    job.linkEl.scrollIntoView({ block: 'center' });
    await sleep(500);
    job.linkEl.click(); // SPA overlay opens with the "Apply to <Company>" panel
    await sleep(3000);

    const ok = await fillAndSubmit(job.company || getCompany(), job.title, job.href);
    if (ok) {
      applied++;
      log(`  progress: ${applied}/${CONFIG.MAX_APPLICATIONS}`);
    }
    // close the job overlay (top-right ✕) so the next card is clickable
    await sleep(1000);
    (document.querySelector('button[aria-label="Close" i], [class*="Modal" i] button[class*="close" i]') ||
      findButtonByText(document, /^×$|^✕$/))?.click();
    await sleep(1000);
    await humanDelay();
  }

  log(`Finished. ${CONFIG.DRY_RUN ? 'DRY RUN — nothing was actually sent. Set CONFIG.DRY_RUN = false and re-run to apply for real.' : `Applied to ${applied} jobs.`}`);
})();
