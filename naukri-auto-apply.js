/**
 * Naukri Auto-Apply — personal data loaded from .env
 * =================================
 * HOW TO USE:
 * 1. Log in to naukri.com and open a job search, e.g.
 *    https://www.naukri.com/full-stack-developer-jobs?experience=1
 *    (any search works — the script filters titles itself).
 * 2. ALLOW POPUPS for naukri.com (the script opens each job in a popup window
 *    it controls — same origin, so one paste drives many applications).
 *    Chrome: click the blocked-popup icon in the address bar → Always allow.
 * 3. Open DevTools console (F12 → Console), paste this WHOLE file, press Enter.
 *    Keep BOTH the search tab and the popup visible; don't close the popup.
 * 4. It starts in DRY_RUN mode: it opens each matching job and finds the Apply
 *    button but does NOT click it. Watch a couple, then set DRY_RUN = false
 *    and re-paste to apply for real.
 *
 * WHAT IT DOES PER JOB:
 * - Skips "Apply on company site" (external) and already-applied jobs.
 * - Clicks Apply (one-click — Naukri sends your profile + resume).
 * - If Naukri's chatbot questionnaire pops up, answers each question from the
 *   QA bank below (radio/chip options: picks the "yes/willing" style one;
 *   text questions: typed answer). Unmatched questions optionally go to Gemini.
 *
 * NOTES:
 * - When the current results page is exhausted it clicks Next — that reloads
 *   the page and KILLS the script; PASTE AGAIN there. Progress is kept in
 *   localStorage so it continues where it left off.
 * - Naukri changes its HTML often; lookups are text-based to survive that, but
 *   if it stops finding things, update the SELECTORS section.
 * - Auto-applying may violate Naukri's ToS. Delays are human-ish. Use at your own risk.
 */
(async function naukriAutoApply() {
  'use strict';

  // Personal data is injected by the runner from .env (window.__APPLY_CONFIG); nothing PII is hard-coded here.
  const __CFG = (typeof window !== 'undefined' && window.__APPLY_CONFIG) || {};

  // ======================= CONFIG =======================
  const CONFIG = {
    DRY_RUN: true,             // true = open jobs + locate Apply but never click it. Flip to false when ready.
    MAX_APPLICATIONS: 15,      // stop after this many applications this run (tracked across pastes)
    EXTERNAL_BATCH: 4,         // queue this many "apply on company site" jobs, then yield to the runner
    // Wait between applications, randomised between min/max. Raised from 8-20s: an
    // hourly run only needs ~10 applications, so there is a whole hour to spread them
    // over, and a steady application every 10s is a far stronger automation signal
    // than anything the stealth plugin can hide. 10 jobs now take ~8-20 minutes.
    MIN_DELAY_MS: 45000,
    MAX_DELAY_MS: 120000,
    geminiKey: __CFG.geminiKey || '',   // optional: Gemini API key for unmatched chatbot questions
    geminiModel: __CFG.geminiModel || 'gemini-3.5-flash',

    // Job titles to apply to (case-insensitive substring match on the job title)
    TITLE_KEYWORDS: [
      'full stack', 'fullstack', 'full-stack', 'mern', 'backend', 'back end',
      'frontend', 'front end', 'software engineer', 'software developer',
      'web developer', 'ai engineer', 'ai developer', 'ai specialist',
      'ml engineer', 'artificial intelligence', 'machine learning',
      'generative ai', 'gen ai', 'genai', 'llm', 'agentic', 'rag', 'nlp',
      'data analyst', 'data analytics', 'data analysis',
      'python', 'fastapi', 'flask', 'django',
      'react', 'node', 'javascript', 'js developer', 'js engineer',
      'typescript', 'mobile', 'react native', 'sde', 'member of technical staff',
      'graduate engineer', 'trainee', 'associate software engineer', 'junior python', 'junior developer',
    ],
    // Skip jobs whose title contains any of these
    TITLE_BLOCKLIST: [
      'senior staff', 'principal', 'director', 'manager', 'lead', 'devops',
      'data engineer', 'qa', 'test', 'designer', 'sales', 'marketing',
      'unpaid', 'marketing intern', 'sales intern',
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
  // First pattern that matches the question text wins. Naukri chatbot questions
  // are often numeric/short — keep those answers terse and strictly truthful.
  const QA_BANK = [
    [/((start|begin|commencement)\s*date.*(college|course|degree|education|b\.?e|b\.?tech|university|school)|(college|course|degree|education|b\.?e|b\.?tech)\s*(start|joining)\s*date|course start|education start)/i, CV.educationStart],
    [/((end|completion|passing)\s*date.*(college|course|degree|education|b\.?e|b\.?tech|university|school)|(graduation|degree|course|college|education)\s*(end\s*date|completion\s*date|passing\s*date|passing\s*year)|graduation\s*date|passing\s*(year|date)|completion\s*date|course end|education end)/i, CV.educationEnd],
    [/company name|current (company|employer)|organi[sz]ation/i, CV.company || 'Fresher / Recent Graduate'],
    [/notice period|when can you (start|join)|start date|joining|how soon/i, CV.noticePeriod],
    [/current .{0,15}(ctc|salary|compensation|annual)/i, CV.currentCTC],          // bare lakhs number
    [/(expected|desired) .{0,15}(ctc|salary|compensation|pay)|salary expectation/i, CV.expectedCTC], // bare lakhs
    [/years? of (work |professional |total |relevant )?experience|how (long|many years)|total experience|relevant experience/i, CV.yearsNumber || '0'],
    [/current (work )?experience|describe.*experience/i, CV.yearsOfExperience || CV.currentRole],
    [/remote|work from home|wfh/i, CV.remoteOk],
    [/reloc|move to|shift to|based out of|work from (our )?office|commute|on-?site/i, CV.relocate],
    [/e-?mail/i, CV.email], // before location — "Email address" must not match /address/
    [/where are you .{0,15}(based|located)|current location|city|address/i, CV.location],
    [/visa|sponsorship|work authorization|legally authorized|right to work|citizen/i, CV.workAuth],
    [/\blinkedin\b/i, CV.linkedin],
    [/\bgithub\b/i, CV.github],
    [/portfolio|personal website/i, CV.portfolio],
    [/linkedin|github|portfolio|website|link/i, CV.links],
    [/why (do you want|are you interested|this role|this company|us|join)/i,
      `I am ${CV.currentRole || 'a software developer'} skilled in ${(CV.skills || '').split(',').slice(0, 8).join(', ')}. ${CV.highlights[0] || ''}`],
    [/tell (us|me) about yourself|introduce yourself|about you|summary/i,
      [`I'm ${CV.name}, ${CV.currentRole}.`, CV.highlights[0], CV.highlights[1]].filter(Boolean).join(' ')],
    [/react|frontend|front-end|node|backend|back-end|api|\b(ai|llm|ml|machine learning|genai|langchain|python)\b/i,
      `My hands-on skills include ${CV.skills}. ${CV.highlights[0] || ''}`.trim()],
    [/education|degree|university|college|qualification/i, CV.educationFull || CV.education],
    [/phone|contact number|mobile/i, CV.phone],
    [/^name$|your name|full name|candidate name|first name/i, CV.name],
  ];

  const GENERIC_ANSWER =
    `I'm ${CV.name}, ${CV.currentRole}. ` + (CV.highlights[0] || '');

  // ======================= HELPERS =======================
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const humanDelay = () => sleep(CONFIG.MIN_DELAY_MS + Math.random() * (CONFIG.MAX_DELAY_MS - CONFIG.MIN_DELAY_MS));
  // Instantly materialising a full sentence is the most obviously non-human thing
  // the script does. Insert it in 1-3 char bursts with jittered gaps instead.
  const typeLikeHuman = async (doc, text) => {
    for (let i = 0; i < text.length;) {
      const n = 1 + Math.floor(Math.random() * 3);
      doc.execCommand('insertText', false, text.slice(i, i + n));
      i += n;
      await sleep(45 + Math.random() * 95);
    }
  };
  const log = (...a) => console.log('%c[auto-apply]', 'color:#4a90d9;font-weight:bold', ...a);

  function visible(el) {
    return el && el.offsetParent !== null && !el.disabled;
  }

  function findButtonByText(root, regex) {
    return [...root.querySelectorAll('button, a, [role="button"], [type="submit"], div[class*="btn" i]')]
      .find((b) => visible(b) && regex.test(b.textContent.trim()) && b.textContent.trim().length < 40);
  }

  async function waitFor(fn, timeoutMs = 10000, pollMs = 300) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      let res = null;
      try { res = fn(); } catch (e) { /* popup mid-navigation */ }
      if (res) return res;
      await sleep(pollMs);
    }
    return null;
  }

  async function answerQuestion(questionText, optionTexts = []) {
    if (!optionTexts.length) {
      for (const [pattern, answer] of QA_BANK) {
        if (pattern.test(questionText) && String(answer || '').trim()) return String(answer);
      }
    }
    if (CONFIG.geminiKey) {
      const { resumeContext, ...cvMeta } = CV;
      const ctxText = `My CV Profile:\n${JSON.stringify(cvMeta)}${resumeContext ? `\n\nFull Resume Text:\n${resumeContext}` : ''}`;
      const prompt = optionTexts.length
        ? `Pick the SINGLE best matching option from the list below using ONLY facts from my CV and Resume Text. NEVER guess or invent fake dates or experience. Reply with ONLY the exact option text.\n\n${ctxText}\n\nQuestion: ${questionText}\nOptions: ${JSON.stringify(optionTexts)}`
        : `You are answering a job application chatbot question on my behalf. Use ONLY facts from my CV and Resume Text below. NEVER invent fake companies, dates, or experience. Answer in first person, 1-3 sentences, professional, no markdown. If a date or number is expected, answer with just that exact concise value.\n\n${ctxText}\n\nQuestion: ${questionText}`;

      const models = [CONFIG.geminiModel, 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
      for (const model of [...new Set(models.filter(Boolean))]) {
        try {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${CONFIG.geminiKey}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { maxOutputTokens: 200, temperature: 0.1 },
              }),
            }
          );
          if (!res.ok) continue;
          const data = await res.json();
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) return text;
        } catch (e) {}
      }
      log('  ⚠ Gemini call unavailable/failed for:', questionText.slice(0, 50));
    }
    if (!optionTexts.length && /about yourself|introduce|why.*(role|company|hire|join)|cover|summary|project|anything else/i.test(questionText)) {
      return GENERIC_ANSWER;
    }
    return '';
  }

  // ======================= SELECTORS (edit here if Naukri changes) =======================
  const SELECTORS = {
    // job cards on the search results page
    jobCards: '.srp-jobtuple-wrapper, article.jobTuple',
    jobTitleLink: 'a.title',
    // job detail page (inside the popup)
    applyButtonText: /^apply$/i,
    externalApplyText: /company site/i,
    alreadyAppliedText: /^applied/i,
    // "you have already applied" deliberately NOT here — it's a duplicate-apply
    // rejection, not a new application; counting it inflated state.applied.
    appliedToast: /successfully applied|applied successfully|application sent|application submitted|applied to|your application has been sent/i,
    alreadyAppliedToast: /you have already applied/i,
    // chatbot questionnaire drawer (appears after Apply on some jobs)
    chatbot: '[class*="chatbot" i], [class*="_drawer" i][class*="chat" i]',
    botMessage: '[class*="botMsg" i], [class*="bot-msg" i], [class*="message" i] span',
    chatInput: 'div[contenteditable="true"], [class*="chatbot" i] textarea, [class*="chatbot" i] input[type="text"]',
    chatSendText: /^send$|^save$|^submit$|^ok$|^done$/i,
    chatOption: '[class*="chatbot" i] label, [class*="chip" i], [class*="radio" i] label, [class*="checkbox" i] label',
    nextPageText: /^next$/i,
  };

  // ======================= CROSS-PASTE STATE =======================
  const STORE_KEY = 'autoApplyNaukri';
  let state;
  try { state = JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { state = {}; }
  // Dry and live keep SEPARATE seen-lists. seen is recorded before the apply is even
  // attempted, so with one shared list every job a dry run walked was permanently
  // skipped by later live runs — the first live run opened with "16 already seen"
  // and had to page past inventory it had never actually applied to.
  const SEEN_KEY = CONFIG.DRY_RUN ? 'seenDry' : 'seen';
  if (!Array.isArray(state[SEEN_KEY])) state[SEEN_KEY] = [];
  if (typeof state.applied !== 'number') state.applied = 0;
  const saveState = () => localStorage.setItem(STORE_KEY, JSON.stringify(state));

  const titleOk = (t) => {
    const lower = t.toLowerCase();
    return CONFIG.TITLE_KEYWORDS.some((k) => lower.includes(k)) &&
      !CONFIG.TITLE_BLOCKLIST.some((k) => lower.includes(k));
  };

  // ======================= SHARED DROPDOWN / RADIO HELPERS =======================
  const PLACEHOLDER_OPT = /^(?:--\s*)?(?:select|choose|pick|none|please\s+select|make\s+a\s+selection|click\s+here)(?:\s+an?\s+option|\s+one)?[\s.\-:]*$/i;
  const YES_OPT = /^(?:yes|willing|open to|agree|relocat|remote|immediat|authorized|available|i am able|i can|true)\b|\b(?:yes|willing to relocate)\b/i;

  function setSelectNative(doc, sel, value) {
    const win = doc.defaultView || window;
    const desc = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value');
    if (desc?.set) desc.set.call(sel, value);
    else sel.value = value;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    sel.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  function clickRadioOrLabel(doc, r) {
    const lbl = r.closest('label') || (r.id ? doc.querySelector(`label[for="${r.id}"]`) : null);
    if (visible(lbl) && !visible(r)) {
      lbl.click();
    } else {
      r.click();
      if (!r.checked && lbl) lbl.click();
    }
    if (!r.checked) {
      r.checked = true;
      r.dispatchEvent(new Event('input', { bubbles: true }));
      r.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function findRadioLabel(doc, r) {
    const lbl = r.closest('label') || (r.id ? doc.querySelector(`label[for="${r.id}"]`) : null);
    return (lbl?.textContent || r.parentElement?.textContent || r.getAttribute('aria-label') || r.value || '').replace(/\s+/g, ' ').trim();
  }

  function radioInteractive(doc, r) {
    if (!r || r.disabled) return false;
    if (visible(r)) return true;
    const lbl = r.closest('label') || (r.id ? doc.querySelector(`label[for="${r.id}"]`) : null);
    return Boolean(visible(lbl) || visible(r.parentElement));
  }

  function pickOptionByText(optTexts, answerHint, questionText = '') {
    const valid = optTexts
      .map((text, idx) => ({ text: String(text || '').trim(), idx }))
      .filter((o) => o.text && !PLACEHOLDER_OPT.test(o.text));
    if (!valid.length) return -1;

    const cleanHint = String(answerHint || '').trim().replace(/^["'`]+|["'`]+$/g, '').toLowerCase();
    if (cleanHint) {
      const exact = valid.find((o) => o.text.toLowerCase() === cleanHint);
      if (exact) return exact.idx;
      const contains = valid.find((o) => o.text.toLowerCase().includes(cleanHint));
      if (contains) return contains.idx;
      const rev = valid.find((o) => o.text.length >= 2 && cleanHint.includes(o.text.toLowerCase()));
      if (rev) return rev.idx;
      const numMatch = cleanHint.match(/\d+(?:\.\d+)?/);
      if (numMatch) {
        const numRe = new RegExp(`(^|\\D)${numMatch[0].replace('.', '\\.')}(\\D|$)`);
        const byNum = valid.find((o) => numRe.test(o.text));
        if (byNum) return byNum.idx;
      }
    }

    const qCombined = `${questionText} ${valid.map((o) => o.text).join(' ')}`;
    if (/disability|disabled|veteran|criminal|felony/i.test(questionText)) {
      const noOpt = valid.find((o) => /^(?:no\b|none|not )/i.test(o.text));
      if (noOpt) return noOpt.idx;
    }
    if (/gender|^sex\b/i.test(questionText) && CV.gender) {
      const gOpt = valid.find((o) => o.text.toLowerCase() === String(CV.gender).trim().toLowerCase());
      if (gOpt) return gOpt.idx;
    }
    const hasYesNo = valid.some((o) => /^yes\b/i.test(o.text)) && valid.some((o) => /^no\b/i.test(o.text));
    if (hasYesNo || (valid.some((o) => YES_OPT.test(o.text)) && /yes|no|willing|agree|relocat|remote|available|confirm|authoriz|visa|notice/i.test(qCombined))) {
      const yesOpt = valid.find((o) => YES_OPT.test(o.text));
      if (yesOpt) return yesOpt.idx;
    }
    if (/city|location|based|relocat/i.test(questionText) && CV.location) {
      const city = CV.location.split(',')[0].trim().toLowerCase();
      const cityOpt = valid.find((o) => city && o.text.toLowerCase().includes(city));
      if (cityOpt) return cityOpt.idx;
    }
    return -1;
  }

  async function resolveChoiceIndex(optTexts, questionText) {
    let bankHint = '';
    for (const [pattern, answer] of QA_BANK) {
      if (pattern.test(questionText) && String(answer || '').trim()) {
        bankHint = String(answer);
        break;
      }
    }
    let idx = pickOptionByText(optTexts, bankHint, questionText);
    if (idx >= 0) return idx;

    const aiChoice = await answerQuestion(questionText, optTexts);
    if (aiChoice) {
      idx = pickOptionByText(optTexts, aiChoice, questionText);
      if (idx >= 0) return idx;
    }
    return -1;
  }

  async function pickCustomDropdown(doc, trigger, questionText) {
    trigger.scrollIntoView({ block: 'nearest' });
    trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    trigger.click();
    const listSelector = '[role="option"], [role="listbox"] li, [class*="dropdown" i] li, [class*="menu" i] li, [class*="option" i]:not(option), [id*="option" i]';
    const optEls = await waitFor(() => {
      const found = [...doc.querySelectorAll(listSelector)].filter((el) => {
        if (!visible(el)) return false;
        const t = el.textContent.trim();
        return t.length > 0 && t.length < 120 && !PLACEHOLDER_OPT.test(t);
      });
      return found.length ? found : null;
    }, 1800, 200);
    if (!optEls || !optEls.length) return '';

    const optTexts = optEls.map((el) => el.textContent.replace(/\s+/g, ' ').trim());
    let idx = await resolveChoiceIndex(optTexts, questionText);
    if (idx < 0 && optEls.length) idx = 0; // better than leaving required Naukri dropdown blank
    const chosen = optEls[idx];
    if (!chosen) return '';
    chosen.scrollIntoView({ block: 'nearest' });
    chosen.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    chosen.click();
    return optTexts[idx];
  }

  // ======================= CHATBOT QUESTIONNAIRE (inside popup) =======================
  async function handleChatbot(doc) {
    for (let turn = 0; turn < 15; turn++) {
      await sleep(2500);
      const drawer = doc.querySelector(SELECTORS.chatbot);
      if (!drawer || !visible(drawer)) return true;    // chatbot gone → done

      // Latest bot question = last non-empty bot message in the drawer
      const msgs = [...drawer.querySelectorAll(SELECTORS.botMessage)]
        .map((m) => m.textContent.trim()).filter(Boolean);
      const question = msgs[msgs.length - 1] || drawer.textContent.trim().slice(0, 200);
      log(`  🤖 Q: "${question.slice(0, 80)}"`);

      // 1a. Native <select> or custom dropdown inside chatbot
      const chatSelect = [...drawer.querySelectorAll('select')].find(visible);
      const chatCustomDd = [...drawer.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"], [class*="dropdown" i] input[readonly]')].find(visible);

      // 1b. Option chips / radios (including hidden input[type="radio"] with visible label) / [role="radio"]
      const rawOptions = [
        ...drawer.querySelectorAll(SELECTORS.chatOption),
        ...drawer.querySelectorAll('[role="radio"]'),
        ...drawer.querySelectorAll('input[type="radio"]'),
      ];
      const optionEntries = [];
      const seenOptionText = new Set();
      for (const el of rawOptions) {
        if (el.tagName === 'INPUT' && el.type === 'radio') {
          if (!radioInteractive(doc, el)) continue;
          const t = findRadioLabel(doc, el);
          if (t && t.length < 80 && !seenOptionText.has(t.toLowerCase())) {
            seenOptionText.add(t.toLowerCase());
            optionEntries.push({ el, text: t, isRadioInput: true });
          }
          continue;
        }
        if (!visible(el)) continue;
        const t = el.textContent.replace(/\s+/g, ' ').trim();
        if (t.length > 0 && t.length < 80 && !seenOptionText.has(t.toLowerCase())) {
          seenOptionText.add(t.toLowerCase());
          optionEntries.push({ el, text: t, isRadioInput: false });
        }
      }

      if (optionEntries.length) {
        const optTexts = optionEntries.map((o) => o.text);
        let idx = await resolveChoiceIndex(optTexts, question);
        if (idx < 0) {
          log(`  ⚠ chatbot: no truthful option match for "${question.slice(0, 50)}" — finish manually.`);
          return false;
        }
        const picked = optionEntries[idx];
        if (picked.isRadioInput) clickRadioOrLabel(doc, picked.el);
        else {
          picked.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
          picked.el.click();
        }
        log(`  ☑ picked option: "${picked.text.slice(0, 50)}"`);
      } else if (chatSelect) {
        const optTexts = [...chatSelect.options].map((o) => o.textContent.trim());
        const idx = await resolveChoiceIndex(optTexts, question);
        if (idx < 0) {
          log(`  ⚠ chatbot: no truthful dropdown match for "${question.slice(0, 50)}" — finish manually.`);
          return false;
        }
        const opt = chatSelect.options[idx];
        setSelectNative(doc, chatSelect, opt.value);
        log(`  ☑ picked select: "${opt.textContent.trim().slice(0, 50)}"`);
      } else if (chatCustomDd) {
        const pickedText = await pickCustomDropdown(doc, chatCustomDd, question);
        if (!pickedText) {
          log(`  ⚠ chatbot: custom dropdown had no selectable option for "${question.slice(0, 50)}" — finish manually.`);
          return false;
        }
        log(`  ☑ picked dropdown: "${pickedText.slice(0, 50)}"`);
      } else {
        // 2. Free-text answer into the contenteditable / input
        const input = [...drawer.querySelectorAll(SELECTORS.chatInput)].filter(visible).pop();
        if (!input) { log('  ⚠ chatbot: no options and no input found — finish it manually.'); return false; }
        const answer = await answerQuestion(question);
        if (!answer) {
          log(`  ⚠ chatbot: skipped dummy fill for unknown question "${question.slice(0, 50)}" — finish manually.`);
          return false;
        }
        if (input.isContentEditable) {
          input.focus();
          doc.getSelection().selectAllChildren(input);
          await typeLikeHuman(doc, String(answer));
        } else {
          const proto = input.tagName === 'TEXTAREA' ? doc.defaultView.HTMLTextAreaElement.prototype
            : doc.defaultView.HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, answer);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        log(`  ✍ A: "${String(answer).slice(0, 60)}"`);
      }

      await sleep(800);
      const send = findButtonByText(drawer, SELECTORS.chatSendText) ||
        drawer.querySelector('[class*="send" i]');
      if (send) send.click();
      else {
        // some inputs submit on Enter
        const input = [...drawer.querySelectorAll(SELECTORS.chatInput)].filter(visible).pop();
        input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
      }
    }
    log('  ⚠ chatbot: too many turns — finish it manually.');
    return false;
  }

  // ======================= MODAL / DIALOG QUESTIONNAIRE =======================
  async function handleModalQuestions(doc) {
    const YES = /yes|willing|open to|agree|relocat|remote|immediat|authorized|available|true|bengaluru|hyderabad|pune/i;

    for (let pass = 0; pass < 2; pass++) {
      const modal = doc.querySelector(
        '[role="dialog"], [class*="modal" i], [class*="drawer" i], [class*="apply" i][class*="popup" i], [class*="screening" i], [class*="question" i], div[class*="apply-message" i]'
      ) || doc.body;

      // 1a. Native Radio buttons (supports CSS-hidden inputs inside visible labels!)
      const radios = [...modal.querySelectorAll('input[type="radio"]')].filter((r) => radioInteractive(doc, r));
      const radioGroups = new Map();
      let anonIdx = 0;
      for (const r of radios) {
        const name = r.name || r.getAttribute('name') || r.closest('fieldset, [role="radiogroup"], [class*="question" i]') || `anon_${++anonIdx}`;
        if (!radioGroups.has(name)) radioGroups.set(name, []);
        radioGroups.get(name).push(r);
      }

      for (const [, group] of radioGroups) {
        if (group.some((r) => r.checked)) continue;
        const optTexts = group.map((r) => findRadioLabel(doc, r));
        const qText = (group[0].closest('fieldset, [role="radiogroup"], [class*="question" i]')?.textContent || optTexts.join(' ')).slice(0, 180);
        let idx = await resolveChoiceIndex(optTexts, qText);
        if (idx < 0) {
          idx = group.findIndex((r, n) => YES.test(optTexts[n]));
          if (idx < 0) idx = 0;
        }
        const pick = group[idx];
        try {
          clickRadioOrLabel(doc, pick);
          log(`    radio: "${(optTexts[idx] || pick.value || '').slice(0, 30)}"`);
        } catch (e) {}
      }

      // 1b. ARIA radiogroups without native <input type="radio">
      for (const rg of modal.querySelectorAll('[role="radiogroup"]')) {
        if (!visible(rg) || rg.querySelector('input[type="radio"]')) continue;
        const items = [...rg.querySelectorAll('[role="radio"]')].filter(visible);
        if (!items.length || items.some((el) => el.getAttribute('aria-checked') === 'true')) continue;
        const optTexts = items.map((el) => el.textContent.replace(/\s+/g, ' ').trim());
        const qText = (rg.getAttribute('aria-label') || rg.closest('[class*="question" i], div')?.textContent || '').slice(0, 180);
        let idx = await resolveChoiceIndex(optTexts, qText);
        if (idx < 0) idx = 0;
        try {
          items[idx].click();
          log(`    aria-radio: "${optTexts[idx].slice(0, 30)}"`);
        } catch (e) {}
      }

      // 2. Option Chips / Clickable tags
      const chips = [...modal.querySelectorAll('[class*="chip" i], [class*="option" i]:not(select):not(input):not(option)')].filter(visible);
      for (const chip of chips) {
        const text = chip.textContent.trim();
        if (YES.test(text)) {
          try { chip.click(); log(`    chip: "${text.slice(0, 30)}"`); } catch (e) {}
        }
      }

      // 3. Checkboxes (agreements, required, or positive match)
      const checkboxes = [...modal.querySelectorAll('input[type="checkbox"]')].filter((cb) => radioInteractive(doc, cb));
      for (const cb of checkboxes) {
        const label = findRadioLabel(doc, cb);
        if (cb.required || YES.test(label) || /agree|consent|terms|confirm|relocate|declaration/i.test(label)) {
          try {
            if (!cb.checked) { clickRadioOrLabel(doc, cb); log(`    check: "${label.slice(0, 30)}"`); }
          } catch (e) {}
        }
      }

      // 4. Text Inputs, Number Inputs & Textareas
      const inputs = [...modal.querySelectorAll('input[type="text"], input[type="number"], input:not([type]), textarea')].filter(visible);
      for (const input of inputs) {
        if (input.getAttribute('role') === 'combobox' || input.readOnly) continue;
        if (input.value && input.value.trim()) continue; // already filled
        const label = (
          input.getAttribute('aria-label') ||
          input.placeholder ||
          input.closest('label')?.textContent ||
          input.closest('[class*="form-group" i], [class*="field" i], [class*="question" i]')?.querySelector('label, [class*="title" i], [class*="label" i]')?.textContent ||
          input.name || ''
        ).replace(/\s+/g, ' ').trim();

        const answer = await answerQuestion(label || 'experience');
        if (answer) {
          try {
            input.focus();
            if (input.isContentEditable) {
              doc.getSelection().selectAllChildren(input);
              await typeLikeHuman(doc, String(answer));
            } else {
              const proto = input.tagName === 'TEXTAREA' ? doc.defaultView.HTMLTextAreaElement.prototype
                : doc.defaultView.HTMLInputElement.prototype;
              Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, String(answer));
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.dispatchEvent(new Event('change', { bubbles: true }));
            }
            log(`    field "${label.slice(0, 25)}": "${String(answer).slice(0, 30)}"`);
          } catch (e) {}
        }
      }

      // 5a. Native <select> dropdowns (React-safe native setter + placeholder guard)
      const selects = [...modal.querySelectorAll('select')].filter(visible);
      for (const sel of selects) {
        const curText = sel.selectedOptions?.[0]?.textContent?.trim() || '';
        if (sel.value && !PLACEHOLDER_OPT.test(curText)) continue;
        const label = (
          sel.getAttribute('aria-label') ||
          sel.closest('label')?.textContent ||
          sel.closest('[class*="form-group" i], [class*="field" i], [class*="question" i]')?.querySelector('label, [class*="title" i], [class*="label" i]')?.textContent ||
          ''
        ).trim();
        const optTexts = [...sel.options].map((o) => o.textContent.trim());
        let idx = await resolveChoiceIndex(optTexts, label || 'experience');
        if (idx < 0) {
          idx = optTexts.findIndex((o) => !PLACEHOLDER_OPT.test(o));
        }
        if (idx >= 0) {
          const opt = sel.options[idx];
          setSelectNative(doc, sel, opt.value);
          log(`    select "${label.slice(0, 20)}": "${opt.textContent.trim()}"`);
        }
      }

      // 5b. Custom React/ARIA dropdowns inside modal
      const customDropdowns = [
        ...modal.querySelectorAll('[role="combobox"]:not(select), button[aria-haspopup="listbox"], [aria-haspopup="listbox"]:not(select), [class*="dropdown" i] input[readonly]'),
      ].filter(visible);
      for (const dd of customDropdowns) {
        const cur = (dd.value || dd.textContent || '').trim();
        if (cur && !PLACEHOLDER_OPT.test(cur)) continue;
        const label = (
          dd.getAttribute('aria-label') ||
          dd.closest('[class*="form-group" i], [class*="field" i], [class*="question" i]')?.querySelector('label, [class*="title" i], [class*="label" i]')?.textContent ||
          dd.placeholder || ''
        ).trim();
        const picked = await pickCustomDropdown(doc, dd, label || 'experience');
        if (picked) log(`    dropdown "${label.slice(0, 20)}": "${picked.slice(0, 30)}"`);
      }

      await sleep(1000);

      // 6. Click the final submit/apply/save button in the modal
      const submitBtn = findButtonByText(modal, /^(save\s*&\s*apply|save\s*and\s*apply|^save$|^apply$|submit|continue)$/i) ||
        findButtonByText(doc, /^(save\s*&\s*apply|save\s*and\s*apply|^save$|^apply$|submit)$/i);
      if (submitBtn) {
        log(`    clicking questionnaire button: "${submitBtn.textContent.trim()}"`);
        submitBtn.click();
        await sleep(2500);
      } else {
        break;
      }
    }
  }

  // ======================= APPLY TO ONE JOB (in popup) =======================
  async function applyInPopup(popup, job) {
    popup.location.href = job.href;
    const applyBtn = await waitFor(() => {
      const doc = popup.document;
      if (!doc || doc.readyState !== 'complete') return null;
      if (findButtonByText(doc, SELECTORS.externalApplyText)) return 'external';
      const btn = findButtonByText(doc, SELECTORS.applyButtonText) ||
        doc.querySelector('#apply-button, button[id*="apply" i]');
      if (btn && SELECTORS.alreadyAppliedText.test(btn.textContent.trim())) return 'applied';
      return btn;
    }, 15000);

    if (!applyBtn) { log('  ⚠ no Apply button found — skipping.'); return false; }
    // In-page JS can't follow the handoff to the employer's domain (cross-origin),
    // so hand the job to the Node runner, which applies on the company site itself.
    if (applyBtn === 'external') { log(`  🔗 EXTERNAL | ${job.title} | ${job.href}`); return 'external'; }
    if (applyBtn === 'applied') { log('  already applied — skipping.'); return false; }

    if (CONFIG.DRY_RUN) {
      log(`  🔍 DRY_RUN — would click: "${applyBtn.textContent.trim()}". Set DRY_RUN=false to apply for real.`);
      return true;
    }

    applyBtn.click();

    // popup.document MUST be re-read on every check. Clicking Apply can navigate the
    // popup, and a navigation replaces the Document object — the old code captured it
    // once, so from then on every check ran against a detached document: textContent
    // never carried the toast and applyBtn.isConnected was false. A genuinely
    // successful apply therefore reported "could not confirm success", and the
    // calibration dump printed an empty button list (the tell-tale of a dead
    // document). Dry runs return before the click, so only live runs ever hit it.
    const doc = () => popup.document;

    // Only the button we actually clicked counts as a state change. Scanning every
    // button for /^applied/i matched unrelated chrome ("Applied filters", an
    // already-applied entry in a similar-jobs rail) and confirmed a success that
    // never happened. If Naukri swaps the node out instead of relabelling it,
    // isConnected goes false and we fall back to the toast text.
    const confirmed = () => {
      const d = doc();
      if (!d || !d.body) return false;
      return SELECTORS.appliedToast.test(d.body.textContent) ||
        (applyBtn.isConnected && SELECTORS.alreadyAppliedText.test(applyBtn.textContent.trim()));
    };

    function hasQuestionnaire(d) {
      if (!d || !d.body) return null;
      // Chatbot drawer
      const drawer = d.querySelector(SELECTORS.chatbot);
      if (drawer && visible(drawer)) return 'chatbot';

      // Modal/dialog questionnaire
      const modal = d.querySelector(
        '[role="dialog"], [class*="modal" i], [class*="drawer" i], [class*="screening" i], [class*="questionnaire" i], [class*="apply-message" i]'
      );
      if (modal && visible(modal)) {
        const hasInputs = modal.querySelectorAll('input, textarea, select, [class*="chip" i], [class*="radio" i]').length > 0;
        if (hasInputs) return 'modal';
      }

      // Save/Apply button along with questionnaire fields
      const saveBtn = findButtonByText(d, /^(save\s*&\s*apply|save\s*and\s*apply|^save$|^apply$)/i);
      const inputs = [...d.querySelectorAll('input[type="radio"], input[type="checkbox"], input[type="text"], textarea')].filter(visible);
      if (saveBtn && inputs.length > 0) return 'modal';

      return null;
    }

    // Race the questionnaire drawer/modal against the applied confirmation
    const outcome = await waitFor(() => {
      const d = doc();
      if (!d || !d.body) return null;
      if (SELECTORS.alreadyAppliedToast.test(d.body.textContent)) return 'duplicate';
      const qKind = hasQuestionnaire(d);
      if (qKind) return qKind;
      return confirmed() ? 'applied' : null;
    }, 12000);
    if (outcome === 'duplicate') { log('  ↩ already applied to this job — not counting it.'); return false; }
    if (outcome === 'chatbot') {
      const ok = await handleChatbot(doc());
      if (!ok) return false;
    } else if (outcome === 'modal') {
      await handleModalQuestions(doc());
    }

    // Confirm success (toast or Apply button turned into "Applied")
    const success = outcome === 'applied' || await waitFor(confirmed, 12000);
    if (success) {
      log('  ✅ applied');
    } else {
      // The confirmation wording is the one thing we could not verify without a real
      // apply. Dump what the page actually said so the regex can be calibrated
      // instead of guessing again.
      const d = doc();
      // An external job can render a generic "Apply" before its real
      // "Apply on company site" control exists, so the pre-click external check
      // sometimes passes too early and we click the wrong button. Re-check now:
      // if the page is in fact external, hand it to the runner's external queue
      // (which applies on the employer's own site) instead of burning it as an
      // unexplained failure. Observed live on fafadia-tech, whose calibration dump
      // read: visible buttons ["2","Save","Apply on company site"].
      if (d && findButtonByText(d, SELECTORS.externalApplyText)) {
        log(`  🔗 EXTERNAL | ${job.title} | ${job.href}`);
        return 'external';
      }
      const btns = d && d.body ? [...d.querySelectorAll('button')].filter(visible)
        .map((b) => b.textContent.trim()).filter(Boolean).slice(0, 8) : [];
      log('  ⚠ could not confirm success — check the popup.');
      log(`  🔬 calibration — url: ${d ? d.location.href.slice(0, 120) : '(no document)'}`);
      log(`  🔬 calibration — visible buttons: ${JSON.stringify(btns)}`);
      log(`  🔬 calibration — page text: "${d && d.body ? d.body.textContent.replace(/\s+/g, ' ').trim().slice(0, 300) : ''}"`);
    }
    return !!success;
  }

  // ======================= MAIN LOOP =======================
  log(`Starting. DRY_RUN=${CONFIG.DRY_RUN}, max=${CONFIG.MAX_APPLICATIONS}, applied so far: ${state.applied}`);
  if (!/naukri\./.test(location.hostname)) { log('⚠ Open a naukri.com job search first.'); return; }

  // Naukri renders the results list client-side, so the cards are not in the DOM
  // at injection time. Without this wait the first loop pass saw 0 cards, found no
  // "Next" button either, and exited with "No more pages" a second after starting.
  const waitForCards = async (timeoutMs = 30000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ([...document.querySelectorAll(SELECTORS.jobCards)].filter(visible).length) return true;
      await sleep(500);
    }
    return false;
  };
  if (!(await waitForCards())) {
    log('No job cards rendered after 30s — search page may have changed or been blocked.');
    return;
  }

  const popup = window.open('about:blank', 'naukriApplyPopup', 'width=1250,height=900');
  if (!popup) {
    log('🚫 POPUP BLOCKED. Allow popups for naukri.com (address-bar icon → Always allow), then paste again.');
    return;
  }

  let extQueued = 0;
  while (state.applied < CONFIG.MAX_APPLICATIONS) {
    const cards = [...document.querySelectorAll(SELECTORS.jobCards)].filter(visible);
    let job = null;

    let nSeen = 0, nFiltered = 0;
    for (const card of cards) {
      const link = card.querySelector(SELECTORS.jobTitleLink);
      if (!link) continue;
      const title = link.textContent.replace(/\s+/g, ' ').trim();
      if (state[SEEN_KEY].includes(link.href)) { nSeen++; continue; }
      if (!titleOk(title)) { nFiltered++; continue; }
      job = { href: link.href, title, card };
      break;
    }

    if (!job) {
      const sample = cards.slice(0, 3).map((c) =>
        `"${(c.querySelector(SELECTORS.jobTitleLink)?.textContent || '?').trim().slice(0, 40)}"`).join(', ');
      // Split the two very different reasons for "nothing to do here": jobs already
      // visited on an earlier run vs jobs the title filter rejected. Reporting a
      // combined "0 match" made an exhausted page look like a broken filter.
      log(`(this page: ${cards.length} cards — ${nSeen} already seen, ${nFiltered} filtered out; sample: ${sample})`);
      const nextBtn = findButtonByText(document, SELECTORS.nextPageText);
      if (nextBtn) {
        log('🌐 Next results page — the page will reload. PASTE THE SCRIPT AGAIN when it loads.');
        popup.close();
        nextBtn.click();
        return;
      }
      log('No more pages. Change your search and paste again.');
      break;
    }

    state[SEEN_KEY].push(job.href);
    saveState();
    log(`▶ Applying: ${job.title} | ${job.href}`);
    job.card.scrollIntoView({ block: 'center' });

    const ok = await applyInPopup(popup, job);
    // Strictly true: 'external' is truthy and must not be counted as an application.
    if (ok === true && !CONFIG.DRY_RUN) {
      state.applied++;
      saveState();
      log(`  progress: ${state.applied}/${CONFIG.MAX_APPLICATIONS}`);
    }
    if (ok === 'external') {
      extQueued++;
      // The runner applies on the employer's own site, but it can only do that while
      // this script is idle: its queue drains under !anyBusy, and applyExternal waits
      // for the next context 'page' event, which would otherwise capture the job popup
      // this script drives. Most naukri developer listings are external, so a loop that
      // runs to MAX_APPLICATIONS keeps the script busy and the queue never drains at
      // all. Hand control back after a small batch instead.
      if (extQueued >= CONFIG.EXTERNAL_BATCH) {
        log(`↩ queued ${extQueued} external jobs — yielding so the runner can apply to them.`);
        break;
      }
    }
    await humanDelay();
  }

  popup.close();
  log(CONFIG.DRY_RUN
    ? 'DRY RUN finished — nothing was actually sent. Set CONFIG.DRY_RUN = false and re-paste to apply for real.'
    : `Finished. Applied to ${state.applied} jobs total. Clear localStorage["${STORE_KEY}"] to reset the counter.`);
})();
