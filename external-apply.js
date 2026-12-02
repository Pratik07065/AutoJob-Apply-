/**
 * External ("Apply on company site") applications.
 *
 * The injected console script CANNOT do this: once Naukri hands off to the
 * employer's own domain the page is cross-origin and in-page JS can't touch it.
 * So the Playwright runner drives it from Node instead — it opens the Naukri job,
 * clicks through to the company site, and fills whatever generic form it lands on.
 *
 * Honest scope: this handles the common "one public form, no login" ATSs
 * (Greenhouse, Lever, SmartRecruiters, Zoho, Keka, Freshteam, plain career pages).
 * Portals that require creating an account with email verification (Workday, Taleo,
 * iCIMS, SuccessFactors, BrassRing) are detected and skipped — they cannot be
 * completed unattended, and half-finishing them is worse than not starting.
 */

const fs = require('fs');
const path = require('path');
const MANUAL_CSV = path.join(__dirname, 'manual-review.csv');

function logManualReview(entry) {
  const csvRow = (vals) => vals.map((v) => '"' + String(v || '').replace(/"/g, '""').replace(/\s+/g, ' ').trim() + '"').join(',') + '\n';
  try {
    if (!fs.existsSync(MANUAL_CSV)) {
      fs.writeFileSync(MANUAL_CSV, '\ufeff' + csvRow(['Date', 'Role / Job Title', 'Company ATS Host', 'Application URL']));
    }
    fs.appendFileSync(MANUAL_CSV, csvRow([new Date().toLocaleString(), entry.title, entry.portal, entry.link]));
  } catch (e) { }
}

// ATSs that force account creation / email verification before the form.
const ACCOUNT_REQUIRED = /myworkdayjobs|workday|taleo|icims|successfactors|brassring|oraclecloud|peoplestrong|smartrecruiters\.com\/.*\/login/i;
// Not an application form at all.
const DEAD_END = /linkedin\.com|indeed\.com|glassdoor\./i;

/** Dismiss cookie / GDPR consent overlays that can block form submission */
async function dismissCookieBanner(page) {
  try {
    const btn = page.locator('button, a, [role="button"]').filter({
      hasText: /^(accept all|accept|allow all|i agree|agree & continue|got it|dismiss)$/i
    }).first();
    if (await btn.isVisible({ timeout: 1200 }).catch(() => false)) {
      await btn.click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(500);
    }
  } catch (e) {}
}

/** Classify the page we landed on after the handoff. */
const atsKind = (url) => {
  if (!url || /^about:/.test(url)) return 'unknown';
  if (ACCOUNT_REQUIRED.test(url)) return 'account';
  if (DEAD_END.test(url)) return 'deadend';
  return 'form';
};

/** Yes-ish option picker for radios/selects/consent. */
const YES = /^(yes|i agree|agree|i consent|consent|willing|open to|immediately|available|true)\b/i;

/**
 * Answer bank for external forms. Deliberately separate from the Naukri chatbot
 * bank in naukri-auto-apply.js — that one is injected into a browser page and
 * can't require() anything. First match wins, so order matters.
 */
const answerFor = (label, CV) => {
  // Normalise the label before matching. Real forms label fields as "first_name",
  // "current-ctc" or "currentCtc" as often as "First Name", and the patterns below are
  // written with spaces — so a live run reported
  //   unmatched (7): *first_name, *last_name, current_ctc, expected_ctc, notice_period
  // for five fields the bank already knew how to answer.
  // Matched against BOTH forms: splitting camelCase alone would break single words the
  // patterns rely on ("LinkedIn" -> "Linked In" stops /linkedin/ matching, which the
  // test suite caught), while matching only the raw label misses snake_case forms.
  const raw = String(label || '').trim();
  const normalised = raw
    .replace(/[_-]+/g, ' ')                      // first_name / current-ctc -> spaced
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')      // currentCtc -> current Ctc
    .replace(/\s+/g, ' ')
    .trim();
  const bank = [
    [/first name|given name/i, (CV.name || '').split(' ')[0]],
    [/last name|surname|family name/i, (CV.name || '').split(' ').slice(1).join(' ')],
    [/full name|^name$|your name|candidate name/i, CV.name],
    [/e-?mail/i, CV.email], // before any /address/ pattern
    [/phone|mobile|contact\s*(no|number)|telephone/i, CV.phone], // "Enter contact no" is common on Indian ATS forms
    [/linkedin/i, CV.linkedin],
    [/github/i, CV.github],
    [/portfolio|personal (web)?site|website|blog/i, CV.portfolio],
    [/current (company|employer)|present employer|organi[sz]ation/i, CV.company],
    [/current (job )?title|current role|designation/i, CV.currentRole],
    [/((start|begin|commencement)\s*date.*(college|course|degree|education|b\.?e|b\.?tech|university|school)|(college|course|degree|education|b\.?e|b\.?tech)\s*(start|joining)\s*date|course start|education start)/i, CV.educationStart],
    [/((end|completion|passing)\s*date.*(college|course|degree|education|b\.?e|b\.?tech|university|school)|(graduation|degree|course|college|education)\s*(end\s*date|completion\s*date|passing\s*date|passing\s*year)|graduation\s*date|passing\s*(year|date)|completion\s*date|course end|education end)/i, CV.educationEnd],
    [/cgpa|gpa/i, (String(CV.education || '') + ' ' + String(CV.resumeContext || '')).match(/(\d\.\d{1,2})\s*\/\s*10/)?.[1] || ''],
    [/notice period|when can you (start|join)|availability|start date|joining/i, CV.noticePeriod],
    [/current .{0,15}(ctc|salary|compensation)/i, CV.currentCTC],
    [/(expected|desired) .{0,15}(ctc|salary|compensation|pay)|salary expectation/i, CV.expectedCTC],
    [/years? of|total experience|work experience|experience \(/i, CV.yearsOfExperience || CV.yearsNumber || '0'],
    [/city|current location|where are you based|location|address/i, CV.location],
    [/visa|sponsorship|work authori|legally authori|right to work/i, CV.workAuth],
    [/relocat/i, CV.relocate],
    [/remote|work from home/i, CV.remoteOk],
    [/education|degree|university|college|qualification/i, CV.educationFull || CV.education],
    [/skills|technolog/i, CV.skills],
    [/date of birth|dob/i, CV.dob],
    [/gender/i, CV.gender],
    [/cover letter|why (do you|are you)|tell us|about yourself|summary|message|note to/i,
      `I'm ${CV.name}, ${CV.currentRole}. ${(CV.highlights && CV.highlights[0]) || ''}. My core skills include ${(CV.skills || '').slice(0, 120)}. I am eager to contribute to your team.`.trim()],
  ];
  for (const [re, val] of bank) {
    if (re.test(raw) || re.test(normalised)) {
      if (val != null && String(val).trim() !== '') return String(val);
    }
  }
  return '';
};

function buildCvContextBlock(CV) {
  const { resumeContext, ...meta } = CV || {};
  const parts = [`My CV Profile:\n${JSON.stringify(meta)}`];
  if (resumeContext) parts.push(`Full Resume Text:\n${resumeContext}`);
  return parts.join('\n\n');
}

/** Call Gemini API for fastest short-form answers with multi-model fallback */
async function askGemini(prompt, geminiKey, geminiModel = 'gemini-3.5-flash-lite') {
  if (!geminiKey) return '';
  const models = [geminiModel, 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
  for (const m of [...new Set(models.filter(Boolean))]) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${geminiKey}`,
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
      const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (txt) return txt;
    } catch (e) {}
  }
  return '';
}

const PLACEHOLDER_OPT_RE = /^(?:--\s*)?(?:select|choose|pick|none|please\s+select|make\s+a\s+selection|click\s+here)(?:\s+an?\s+option|\s+one)?[\s.\-:]*$/i;

function isPlaceholderOption(text) {
  const clean = String(text || '').trim();
  return !clean || PLACEHOLDER_OPT_RE.test(clean);
}

function cleanChoiceText(raw) {
  return String(raw || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
}

/**
 * Matches a desired answer or contextual fallback against visible option labels.
 * Returns the index of the best matching option, or -1 if none fits cleanly.
 */
function pickBestOptionIndex(options, answer, label = '', CV = {}) {
  const validIndexes = [];
  for (let i = 0; i < options.length; i++) {
    if (!isPlaceholderOption(options[i])) validIndexes.push(i);
  }
  if (!validIndexes.length) return -1;

  const ans = cleanChoiceText(answer);
  const ansLow = ans.toLowerCase();
  if (ansLow) {
    const exact = validIndexes.find((i) => options[i].trim().toLowerCase() === ansLow);
    if (exact != null) return exact;

    const contains = validIndexes.find((i) => options[i].toLowerCase().includes(ansLow));
    if (contains != null) return contains;

    const revContains = validIndexes.find((i) => {
      const o = options[i].trim().toLowerCase();
      return o.length >= 2 && ansLow.includes(o);
    });
    if (revContains != null) return revContains;

    const numMatch = ansLow.match(/\d+(?:\.\d+)?/);
    if (numMatch) {
      const numRe = new RegExp(`(^|\\D)${numMatch[0].replace('.', '\\.')}(\\D|$)`);
      const byNum = validIndexes.find((i) => numRe.test(options[i]));
      if (byNum != null) return byNum;
    }

    const tokens = ansLow.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    if (tokens.length) {
      let bestIdx = -1;
      let bestScore = 0;
      for (const i of validIndexes) {
        const oLow = options[i].toLowerCase();
        const hits = tokens.filter((t) => oLow.includes(t)).length;
        const score = hits / tokens.length;
        if (hits >= 1 && score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestScore >= 0.5) return bestIdx;
    }
  }

  const combined = `${label} ${options.join(' ')}`;
  const isNegativePrompt = /disability|disabled|veteran|criminal|felony|convict|restricted/i.test(label);
  const hasYesNo = validIndexes.some((i) => /^yes\b/i.test(options[i])) && validIndexes.some((i) => /^no\b/i.test(options[i]));

  if (isNegativePrompt) {
    const noIdx = validIndexes.find((i) => /^(?:no\b|none|not |i don'?t|prefer not)/i.test(options[i].trim()));
    if (noIdx != null) return noIdx;
  }

  if (
    !isNegativePrompt &&
    (hasYesNo ||
      (validIndexes.some((i) => YES.test(options[i])) &&
        /authoriz|visa|relocat|remote|willing|agree|consent|confirm|eligible|legal/i.test(combined)))
  ) {
    const yesIdx = validIndexes.find((i) => YES.test(options[i].trim()));
    if (yesIdx != null) return yesIdx;
  }

  if (/city|location|based|country/i.test(label)) {
    const city = String(CV.location || '').split(',')[0].trim().toLowerCase();
    const cityAliases = city === 'bengaluru' || city === 'bangalore' ? ['bengaluru', 'bangalore'] : city ? [city] : [];
    for (const alias of [...cityAliases, 'india']) {
      const idx = validIndexes.find((i) => options[i].toLowerCase().includes(alias));
      if (idx != null) return idx;
    }
  }

  if (/gender|^sex\b/i.test(label) && CV.gender) {
    const gLow = String(CV.gender).trim().toLowerCase();
    const idx = validIndexes.find((i) => options[i].trim().toLowerCase() === gLow);
    if (idx != null) return idx;
  }

  return -1;
}

/** Collect fillable fields (native + custom ARIA radios/dropdowns) and tag them for Playwright. */
const COLLECT = () => {
  const seen = new Set();
  const out = [];
  const labelFor = (el) => {
    let byFor = '';
    try { if (el.id) byFor = document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.innerText || ''; } catch (e) { }
    const own = el.closest('label')?.innerText || '';
    const labelledBy = (el.getAttribute('aria-labelledby') || '')
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.innerText || '')
      .join(' ')
      .trim();
    const group = el.closest('div,section,fieldset,li')?.innerText || '';
    return (byFor || own || labelledBy || el.getAttribute('aria-label') || el.placeholder || el.name || group)
      .replace(/\s+/g, ' ').trim().slice(0, 150);
  };
  const vis = (el) => Boolean(el && el.getClientRects().length > 0 && !el.disabled && !el.readOnly && el.getAttribute('aria-disabled') !== 'true');
  const radioInteractive = (r) => {
    if (r.disabled) return false;
    if (r.getClientRects().length > 0) return true;
    const lbl = r.closest('label') || (r.id ? document.querySelector(`label[for="${CSS.escape(r.id)}"]`) : null);
    return Boolean(lbl && lbl.getClientRects().length > 0);
  };
  let i = 0;
  let anonGroup = 0;
  for (const el of document.querySelectorAll('input, textarea, select')) {
    const type = (el.type || 'text').toLowerCase();
    if (type === 'hidden' || type === 'submit' || type === 'button') continue;
    if (type === 'radio') {
      if (!radioInteractive(el)) continue;
      if (el.name && seen.has(el.name)) continue;
      const groupEls = el.name
        ? [...document.querySelectorAll(`input[type="radio"][name="${CSS.escape(el.name)}"]`)]
        : [el];
      if (el.name) seen.add(el.name);
      else anonGroup++;
      const opts = groupEls.map((r, n) => {
        r.setAttribute('data-aa-r', `${i}-${n}`);
        const lbl = r.closest('label') || (r.id ? document.querySelector(`label[for="${CSS.escape(r.id)}"]`) : null);
        if (lbl) lbl.setAttribute('data-aa-rl', `${i}-${n}`);
        return (lbl?.innerText || labelFor(r)).replace(/\s+/g, ' ').trim().slice(0, 80);
      });
      const legend = el.closest('fieldset')?.querySelector('legend')?.innerText?.replace(/\s+/g, ' ').trim() || '';
      const qContainer = el.closest('fieldset, [role="radiogroup"], [class*="question" i], [class*="field" i]');
      const qHeading = qContainer?.querySelector('label, legend, p, h3, h4, [class*="label" i]')?.innerText?.replace(/\s+/g, ' ').trim() || '';
      out.push({
        i,
        type,
        label: (legend || qHeading || labelFor(el) || `radio-${anonGroup}`).slice(0, 150),
        options: opts,
        required: el.required || el.getAttribute('aria-required') === 'true',
      });
      i++;
      continue;
    }
    if (type !== 'file' && !vis(el)) continue;
    if (el.tagName === 'INPUT' && el.getAttribute('role') === 'combobox') continue;
    el.setAttribute('data-aa-i', String(i));
    const options = type === 'select-one' || el.tagName === 'SELECT'
      ? [...el.options].map((o) => o.textContent.trim()) : [];
    out.push({ i, type: el.tagName === 'SELECT' ? 'select' : type, label: labelFor(el), options, required: el.required || el.getAttribute('aria-required') === 'true' });
    i++;
  }

  for (const rg of document.querySelectorAll('[role="radiogroup"]')) {
    if (!vis(rg) || rg.querySelector('input[type="radio"]')) continue;
    const roleRadios = [...rg.querySelectorAll('[role="radio"]')].filter(vis);
    if (!roleRadios.length) continue;
    const opts = roleRadios.map((r, n) => {
      r.setAttribute('data-aa-ar', `${i}-${n}`);
      return (r.innerText || r.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    });
    out.push({ i, type: 'aria-radio', label: labelFor(rg).slice(0, 150), options: opts, required: rg.getAttribute('aria-required') === 'true' });
    i++;
  }

  for (const dd of document.querySelectorAll(
    '[role="combobox"]:not(select), button[aria-haspopup="listbox"], [aria-haspopup="listbox"]:not(select), [class*="select__control" i]'
  )) {
    if (!vis(dd) || dd.hasAttribute('data-aa-i') || dd.closest('[data-aa-i]')) continue;
    const lbl = labelFor(dd);
    if (/search/i.test(lbl) && !/location|city|role|skill|country/i.test(lbl)) continue;
    dd.setAttribute('data-aa-i', String(i));
    out.push({
      i,
      type: 'custom-select',
      label: lbl,
      options: [],
      required: dd.getAttribute('aria-required') === 'true',
      currentText: (dd.innerText || dd.value || '').trim(),
    });
    i++;
  }
  return out;
};

/** Fill every field we have an answer for. Returns a per-field report. */
async function fillFields(page, CV, resumePath, { geminiKey, geminiModel, job, log } = {}) {
  const fields = await page.evaluate(COLLECT);
  const report = [];
  // Labels the answer bank had nothing for. Without this the misses were invisible —
  // a "filled 3/6" line gave no way to tell whether the 3 gaps were optional extras
  // or a required field that would sink the submission.
  const missed = [];
  for (const f of fields) {
    const loc = page.locator(`[data-aa-i="${f.i}"]`).first();
    try {
      if (f.type === 'file') {
        if (resumePath) {
          await loc.setInputFiles(resumePath, { timeout: 15000 });
          await page.waitForTimeout(2000);
          report.push(`file:${f.label.slice(0, 25)}`);
        }
        continue;
      }
      if (f.type === 'checkbox') {
        const isMarketing = /newsletter|marketing|promotional|updates via|subscribe/i.test(f.label);
        const isConsent = f.required || /agree|consent|terms|privacy|confirm|acknowledge|certif|declar|authoriz|accurate|truthful|statement|policy/i.test(f.label);
        if (!isMarketing && (isConsent || !f.label || f.label.length < 120)) {
          await loc.check({ timeout: 5000 }).catch(() => {});
          report.push(`check:${f.label.slice(0, 25)}`);
        }
        continue;
      }
      if (f.type === 'radio' || f.type === 'aria-radio') {
        const directAns = answerFor(f.label, CV);
        let n = pickBestOptionIndex(f.options, directAns, f.label, CV);
        if (n < 0 && geminiKey && f.options.length) {
          const prompt = `Pick the SINGLE best matching option from the list below using ONLY facts from my CV and Resume Text. Never guess or invent experience. Reply with ONLY the exact option text.\n\n${buildCvContextBlock(CV)}\n\nQuestion: ${f.label}\nOptions: ${JSON.stringify(f.options)}`;
          const aiPick = await askGemini(prompt, geminiKey, geminiModel);
          if (aiPick) n = pickBestOptionIndex(f.options, aiPick, f.label, CV);
        }
        if (n >= 0) {
          if (f.type === 'aria-radio') {
            await page.locator(`[data-aa-ar="${f.i}-${n}"]`).first().click({ timeout: 6000 });
          } else {
            const radioLoc = page.locator(`[data-aa-r="${f.i}-${n}"]`).first();
            const labelLoc = page.locator(`[data-aa-rl="${f.i}-${n}"]`).first();
            let checked = false;
            try {
              await radioLoc.check({ timeout: 4000 });
              checked = await radioLoc.isChecked().catch(() => true);
            } catch (e) {}
            if (!checked && (await labelLoc.count()) > 0) {
              await labelLoc.click({ timeout: 4000 }).catch(() => {});
              checked = await radioLoc.isChecked().catch(() => false);
            }
            if (!checked) {
              await radioLoc.check({ force: true, timeout: 4000 }).catch(() => {});
            }
          }
          report.push(`radio:${f.label.slice(0, 20)}=${f.options[n] || ''}`);
        } else {
          missed.push((f.required ? '*' : '') + (f.label || 'radio').slice(0, 30));
        }
        continue;
      }

      if (f.type === 'custom-select') {
        if (f.currentText && !isPlaceholderOption(f.currentText)) continue;
        await loc.scrollIntoViewIfNeeded().catch(() => {});
        await loc.click({ timeout: 5000 }).catch(() => {});
        let optTexts = [];
        for (let w = 0; w < 4; w++) {
          await page.waitForTimeout(300);
          optTexts = await page
            .locator('[role="option"], [role="listbox"] li, [id*="react-select"][id*="-option-"], [class*="select__option" i], [class*="dropdown" i] li')
            .evaluateAll((els) =>
              els
                .filter((e) => e.getClientRects().length > 0)
                .map((e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim())
            )
            .catch(() => []);
          if (optTexts.length) break;
        }
        if (optTexts.length) {
          const ans = answerFor(f.label, CV);
          let n = pickBestOptionIndex(optTexts, ans, f.label, CV);
          if (n < 0 && geminiKey) {
            const prompt = `Pick the SINGLE best matching option from the list below using ONLY facts from my CV and Resume Text. Never guess or invent experience. Reply with ONLY the exact option text.\n\n${buildCvContextBlock(CV)}\n\nQuestion: ${f.label}\nOptions: ${JSON.stringify(optTexts)}`;
            const aiPick = await askGemini(prompt, geminiKey, geminiModel);
            if (aiPick) n = pickBestOptionIndex(optTexts, aiPick, f.label, CV);
          }
          if (n >= 0) {
            const targetText = optTexts[n];
            const clicked = await page
              .evaluate((chosen) => {
                const els = [
                  ...document.querySelectorAll(
                    '[role="option"], [role="listbox"] li, [id*="react-select"][id*="-option-"], [class*="select__option" i], [class*="dropdown" i] li'
                  ),
                ].filter((e) => e.getClientRects().length > 0);
                const el = els.find((e) => (e.innerText || e.textContent || '').replace(/\s+/g, ' ').trim() === chosen);
                if (!el) return false;
                el.scrollIntoView({ block: 'nearest' });
                el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                el.click();
                return true;
              }, targetText)
              .catch(() => false);
            if (clicked) {
              report.push(`select:${f.label.slice(0, 20)}=${targetText.slice(0, 25)}`);
              await page.waitForTimeout(250);
              continue;
            }
          }
        }
        await page.keyboard.press('Escape').catch(() => {});
        missed.push((f.required ? '*' : '') + (f.label || 'custom-select').slice(0, 30));
        continue;
      }

      let answer = answerFor(f.label, CV);

      // Dynamic Gemini generation using full Resume Context for cover letters or unmatched questions
      const isCover = /cover letter|message|pitch|note to|summary/i.test(f.label);
      if ((!answer || isCover) && geminiKey) {
        const ctxBlock = buildCvContextBlock(CV);
        const prompt = isCover
          ? `Write a concise, professional 2-paragraph cover letter for the role "${job?.title || 'this position'}" at "${job?.company || 'your company'}" on my behalf using ONLY facts from my CV and Resume Text. Keep it under 180 words, ready to paste, no placeholders.\n\n${ctxBlock}`
          : `You are answering a job application screening question on my behalf. Use ONLY facts from my CV and Resume Text below. NEVER invent fake companies, dates, or experience. Keep it concise (1-3 sentences), first-person. If a date or number is expected, give the exact concise value.${f.options?.length ? ` Pick the single best matching option verbatim from: ${JSON.stringify(f.options)}` : ''}\n\n${ctxBlock}\n\nQuestion: ${f.label}`;
        const aiAnswer = await askGemini(prompt, geminiKey, geminiModel);
        if (aiAnswer) {
          answer = aiAnswer;
          if (log) log(`    🤖 Gemini answered "${f.label.slice(0, 25)}": "${aiAnswer.slice(0, 35)}..."`);
        }
      }

      if (f.type === 'select') {
        let matchIdx = pickBestOptionIndex(f.options, answer, f.label, CV);
        if (matchIdx < 0 && geminiKey && f.options.length) {
          const prompt = `Pick the SINGLE best matching option from the list below using ONLY facts from my CV and Resume Text. Reply with ONLY the exact option text.\n\n${buildCvContextBlock(CV)}\n\nQuestion: ${f.label}\nOptions: ${JSON.stringify(f.options)}`;
          const aiPick = await askGemini(prompt, geminiKey, geminiModel);
          if (aiPick) matchIdx = pickBestOptionIndex(f.options, aiPick, f.label, CV);
        }
        if (matchIdx >= 0) {
          const matchLabel = f.options[matchIdx];
          await loc.selectOption({ index: matchIdx }, { timeout: 8000 }).catch(() => loc.selectOption({ label: matchLabel }, { timeout: 8000 }));
          report.push(`select:${f.label.slice(0, 20)}=${matchLabel}`);
        } else {
          missed.push((f.required ? '*' : '') + (f.label || 'select').slice(0, 30));
        }
        continue;
      }

      if (!answer) { missed.push((f.required ? '*' : '') + (f.label || f.type).slice(0, 30)); continue; }
      await loc.fill(String(answer), { timeout: 8000 });
      await loc.dispatchEvent('blur').catch(() => {});
      report.push(`${f.label.slice(0, 25)}=${String(answer).slice(0, 25)}`);
    } catch (e) { /* one stubborn field must not abort the form */ }
  }
  return { count: fields.length, report, missed };
}

const SUBMIT_RE = /submit\s*application|submit|apply\s*now|^apply$|send\s*application|^send$|finish|complete/i;
const NOT_SUBMIT_RE = /draft|cancel|back|filter|search|notify|skip|more|login|sign in|google/i;
const SUCCESS_RE = /thank you|thanks for (applying|your interest)|application (has been )?(received|submitted|sent|complete)|successfully applied|we (have )?received your application|your application is in|response has been recorded|we will get back to you|profile received|registered successfully/i;

/** Find a submit-ish button by visible text or form submit button. */
async function findSubmit(page) {
  const handle = await page.evaluateHandle(([subSrc, notSrc]) => {
    const subRe = new RegExp(subSrc, 'i');
    const notRe = new RegExp(notSrc, 'i');
    const els = [...document.querySelectorAll('button, input[type="submit"], a[role="button"], [role="button"]')];
    const vis = (el) => el.getClientRects().length > 0 && !el.disabled && !el.hasAttribute('disabled');
    const textMatch = els.find((b) => {
      const t = (b.value || b.textContent || '').replace(/\s+/g, ' ').trim();
      return vis(b) && t.length < 50 && subRe.test(t) && !notRe.test(t);
    });
    if (textMatch) return textMatch;
    return [...document.querySelectorAll('form button[type="submit"], form input[type="submit"], button[type="submit"]')].find((b) => {
      const t = (b.value || b.textContent || '').replace(/\s+/g, ' ').trim();
      return vis(b) && !notRe.test(t);
    }) || null;
  }, [SUBMIT_RE.source, NOT_SUBMIT_RE.source]);
  const el = handle.asElement();
  return el || null;
}

/**
 * When we can't find a submit button, say WHERE we were and WHAT was on the page.
 * Guessing at the cause of these failures is how you end up tuning regexes blind.
 */
async function calibration(page, fieldCount) {
  const host = (() => { try { return new URL(page.url()).hostname; } catch (e) { return '?'; } })();
  const btns = await page.evaluate(() =>
    [...document.querySelectorAll('button, input[type="submit"], a[role="button"]')]
      .filter((b) => b.getClientRects().length > 0)
      .map((b) => (b.value || b.textContent || '').replace(/\s+/g, ' ').trim())
      .filter((t) => t && t.length < 40).slice(0, 8)
  ).catch(() => []);
  return `${host} | ${fieldCount} fields | buttons: ${JSON.stringify(btns)}`;
}

/**
 * Apply to one external job. Returns {status, detail}.
 * status: applied | would-apply (dry run) | skipped | failed
 */
async function applyExternal(ctx, job, { CV, live, resumePath, geminiKey, geminiModel, log = () => { } }) {
  const page = await ctx.newPage();
  let target = page;
  try {
    await page.goto(job.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);

    const btn = page.locator('button, a').filter({ hasText: /apply on company site/i }).first();
    if (!(await btn.count())) return { status: 'failed', detail: 'no "Apply on company site" button' };

    // the handoff usually opens a new tab; sometimes it navigates in place
    const [popup] = await Promise.all([
      ctx.waitForEvent('page', { timeout: 25000 }).catch(() => null),
      btn.click({ timeout: 15000 }).catch(() => { }),
    ]);
    target = popup || page;
    await target.waitForLoadState('domcontentloaded', { timeout: 60000 }).catch(() => { });
    await target.waitForTimeout(5000); // ATS pages are SPA-heavy
    await dismissCookieBanner(target);

    const kind = atsKind(target.url());
    if (kind === 'account') {
      const host = new URL(target.url()).hostname;
      logManualReview({ title: job.title, link: target.url(), portal: host });
      return { status: 'skipped', detail: `needs an account (logged to manual-review.csv): ${host}` };
    }
    if (kind === 'deadend') return { status: 'skipped', detail: `not an application form: ${new URL(target.url()).hostname}` };

    // Greenhouse/Lever style landing pages need one click to reveal the form.
    // Two passes: the exact labels first, then anything apply-ish, but only while
    // the page still has no real form to fill — otherwise a stray "Apply" link
    // navigates us away from a form that was already there.
    for (const re of [/^(apply|apply for this job|apply now|i'm interested)$/i, /apply/i]) {
      const fieldCount = (await target.evaluate(COLLECT).catch(() => [])).length;
      if (fieldCount > 2) break;
      const opener = target.locator('button, a').filter({ hasText: re }).first();
      if (!(await opener.count().catch(() => 0))) continue;
      await opener.click({ timeout: 8000 }).catch(() => { });
      await target.waitForTimeout(4000);
    }

    // Confirm this is an application form before typing into it. Some handoffs land
    // on the employer's job-search page, whose filter inputs look exactly like form
    // fields — one run filled 13 of them on a search page and found no submit.
    // A real application asks for a resume or at least an email/name.
    const probe = await target.evaluate(COLLECT).catch(() => []);
    const looksLikeForm = probe.some((f) => f.type === 'file') ||
      probe.filter((f) => /e-?mail|full name|first name|resume|cover letter|phone/i.test(f.label)).length >= 2;
    if (!looksLikeForm) {
      return { status: 'skipped', detail: `no application form here — ${await calibration(target, probe.length)}` };
    }

    // up to 3 passes: fill → submit → (next step of a multi-step form)
    let filledTotal = 0;
    for (let step = 0; step < 3; step++) {
      const { count, report, missed } = await fillFields(target, CV, resumePath, { geminiKey, geminiModel, job, log });
      filledTotal += report.length;
      if (report.length) log(`    filled ${report.length}/${count}: ${report.slice(0, 6).join(', ')}`);
      // "*" marks a required field — those are the ones that will block a real submit.
      if (missed.length) log(`    unmatched (${missed.length}): ${missed.slice(0, 8).join(', ')}`);

      await dismissCookieBanner(target);

      if (!live) {
        const sub = await findSubmit(target);
        return {
          status: sub ? 'would-apply' : 'failed',
          detail: sub ? `form filled (${filledTotal} fields), submit found — DRY RUN, not clicked`
            : `no submit button — ${await calibration(target, count)}`
        };
      }

      const sub = await findSubmit(target);
      if (!sub) return { status: 'failed', detail: `no submit button — ${await calibration(target, count)}` };
      await sub.scrollIntoViewIfNeeded().catch(() => {});
      await sub.click({ timeout: 15000 }).catch(() => { });
      await target.waitForTimeout(8000);

      const body = await target.evaluate('document.body.innerText.slice(0, 4000)').catch(() => '');
      if (SUCCESS_RE.test(body) || /thank|confirm|success/i.test(target.url())) {
        return { status: 'applied', detail: `confirmed after ${step + 1} step(s)` };
      }
      // still fields left → probably a multi-step wizard, loop; otherwise give up
      const left = await target.evaluate(COLLECT).catch(() => []);
      if (!left.length) {
        return { status: 'failed', detail: 'submitted but no confirmation text found — verify manually' };
      }
    }
    return { status: 'failed', detail: 'form still incomplete after 3 steps' };
  } catch (e) {
    return { status: 'failed', detail: String(e.message || e).split('\n')[0].slice(0, 120) };
  } finally {
    if (target !== page) await target.close().catch(() => { });
    await page.close().catch(() => { });
  }
}

module.exports = {
  applyExternal, atsKind, answerFor, pickBestOptionIndex, SUCCESS_RE, SUBMIT_RE,
  // exposed so external-apply.test.js can drive them against a local fake form
  fillFieldsForTest: fillFields, findSubmitForTest: findSubmit,
};
