import { api } from '../api.js';
import { escapeHtml } from '../icons.js';

const STEPS = [
  { id: 0, title: 'Identity' },
  { id: 1, title: 'Experience & Skills' },
  { id: 2, title: 'Salary & Links' },
  { id: 3, title: 'Resume & Logins' },
  { id: 4, title: 'Review & Save' },
];

const NOTICE_PRESETS = ['Immediate', '15 days', '30 days', '45 days', '60 days'];
const EXP_PRESETS = ['Fresher (0-1 year)', '1 year', '2 years', '3+ years'];
const ROLE_SUGGESTIONS = ['AI Developer', 'Python Developer', 'Backend Developer', 'Full Stack Developer', 'Data Analyst', 'Software Engineer'];
const LOC_SUGGESTIONS = ['Hyderabad', 'Pune', 'Bengaluru', 'Remote', 'Mumbai', 'Delhi NCR'];
const SEARCH_EXP_PRESETS = [
  { label: '0 yrs (Fresher)', value: '0' },
  { label: '0 & 1 yrs', value: '0,1' },
  { label: '1 yr', value: '1' },
  { label: '2 yrs', value: '2' },
  { label: 'Any', value: '' },
];

function computeYearsNumber(raw) {
  const s = String(raw || '1');
  const mYears = s.match(/(\d+)\s*(?:\+?\s*years?|yrs?)/i);
  const mMonths = s.match(/(\d+)\s*(?:months?|mos?)/i);
  const yrs = mYears ? parseInt(mYears[1], 10) : 0;
  const mos = mMonths ? parseInt(mMonths[1], 10) : 0;
  const total = yrs + (mos >= 6 ? 1 : 0);
  return String(total > 0 ? total : 1);
}

function createEmptyDraft() {
  return {
    isNew: true,
    id: '',
    displayName: '',
    fields: {
      NAME: '',
      EMAIL: '',
      PHONE: '',
      LOCATION: '',
      DOB: '',
      GENDER: 'Prefer not to say',
      CURRENT_ROLE: '',
      COMPANY: '',
      EDUCATION: '',
      EDUCATION_START: '',
      EDUCATION_END: '',
      YEARS_EXPERIENCE: '1 year',
      SKILLS: '',
      JOB_ROLES: '',
      JOB_LOCATIONS: '',
      JOB_EXPERIENCE: '0,1',
      HIGHLIGHTS: '',
      NOTICE_PERIOD: '30 days',
      CURRENT_CTC: '0',
      EXPECTED_CTC: '',
      WORK_AUTH: 'Authorized to work in my country of residence.',
      GITHUB_URL: '',
      LINKEDIN_URL: '',
      PORTFOLIO_URL: '',
      NAUKRI_PROFILE_URL: 'https://www.naukri.com/mnjuser/profile',
      RESUME_FILE: '',
      GOOGLE_EMAIL: '',
      GEMINI_MODEL: 'gemini-3.5-flash-lite',
    },
    highlightsList: ['', '', '', '', ''],
    secrets: {
      GOOGLE_PASSWORD: '',
      GEMINI_KEY: '',
    },
    hasExistingPassword: false,
    hasExistingGeminiKey: false,
    pendingPdf: null,
  };
}

function draftFromDetail(detail) {
  const f = { ...createEmptyDraft().fields, ...(detail.fields || {}) };
  const parts = String(f.HIGHLIGHTS || '')
    .split('||')
    .map((s) => s.trim())
    .filter(Boolean);
  const highlightsList = [0, 1, 2, 3, 4].map((i) => parts[i] || '');
  return {
    isNew: false,
    id: detail.id,
    displayName: detail.displayName || f.NAME || detail.id,
    fields: f,
    highlightsList,
    secrets: {
      GOOGLE_PASSWORD: detail.secrets?.hasGooglePassword ? detail.secrets.googlePasswordMasked : '',
      GEMINI_KEY: detail.secrets?.hasGeminiKey ? detail.secrets.geminiKeyHint : '',
    },
    hasExistingPassword: Boolean(detail.secrets?.hasGooglePassword),
    hasExistingGeminiKey: Boolean(detail.secrets?.hasGeminiKey),
    pendingPdf: null,
  };
}

export function createWizardController(ctx) {
  let step = 0;
  let mode = 'wizard'; // 'wizard' | 'direct'
  let draft = null;
  let envPreviewText = '';
  let loadedProfileKey = null;

  function ensureDraft(forceNew = false) {
    if (forceNew) {
      draft = createEmptyDraft();
      step = 0;
      mode = 'wizard';
      loadedProfileKey = '__new__';
      return;
    }
    const detail = ctx.state.activeProfileDetail;
    const key = detail ? `${detail.id}:${detail.envFile}` : 'none';
    if (!draft || (!draft.isNew && loadedProfileKey !== key)) {
      draft = detail ? draftFromDetail(detail) : createEmptyDraft();
      loadedProfileKey = key;
    }
  }

  function syncHighlightsToField() {
    draft.fields.HIGHLIGHTS = draft.highlightsList
      .map((s) => s.trim())
      .filter(Boolean)
      .join('||');
  }

  function validateStepFields(container) {
    const scope = mode === 'wizard' ? container.querySelector(`[data-step-panel="${step}"]`) : container;
    if (!scope) return true;

    let firstBad = null;
    const inputs = scope.querySelectorAll('input, select, textarea');
    for (const el of inputs) {
      if (el.disabled || el.type === 'hidden') continue;
      // Custom CTC lakhs check
      if (el.name === 'CURRENT_CTC' || el.name === 'EXPECTED_CTC') {
        const val = el.value.trim();
        const firstNum = Number(val.split('-')[0]);
        if (val && (!/^[\d.\-]+$/.test(val) || Number.isNaN(firstNum) || firstNum >= 100)) {
          el.setCustomValidity('Enter annual CTC in Lakhs (LPA), e.g. 4.5 or 12-15 — not rupees.');
        } else {
          el.setCustomValidity('');
        }
      }
      if (!el.checkValidity()) {
        el.classList.add('is-invalid');
        el.setAttribute('aria-invalid', 'true');
        const errBox = el.dataset.error ? document.getElementById(el.dataset.error) : null;
        if (errBox) {
          errBox.textContent = el.validationMessage;
          errBox.classList.add('is-visible');
          el.setAttribute('aria-describedby', el.dataset.error);
        }
        if (!firstBad) firstBad = el;
      }
    }
    // Check SKILLS tag chip list explicitly (backed by a hidden input)
    if ((mode === 'direct' || step === 1) && !String(draft.fields.SKILLS || '').trim()) {
      const skillInput = scope.querySelector('#pf-SKILL_INPUT');
      const skillErr = scope.querySelector('#err-SKILLS');
      if (skillInput) {
        skillInput.classList.add('is-invalid');
        skillInput.setAttribute('aria-invalid', 'true');
        if (!firstBad) firstBad = skillInput;
      }
      if (skillErr) skillErr.classList.add('is-visible');
    }
    if (firstBad) {
      firstBad.focus();
      return false;
    }
    return true;
  }

  function renderField({
    name,
    label,
    value = '',
    type = 'text',
    required = false,
    hint = '',
    placeholder = '',
    autocomplete = 'off',
    pattern = '',
    extraClass = '',
    isIdentifier = false,
  }) {
    const id = `pf-${name}`;
    const errId = `err-${name}`;
    const idAttrs = isIdentifier ? 'autocorrect="off" autocapitalize="none" spellcheck="false"' : '';
    return `
      <div class="field ${extraClass}">
        <label for="${id}">${escapeHtml(label)}${required ? ' <span aria-hidden="true">*</span>' : ''}</label>
        ${hint ? `<span id="hint-${name}" class="hint">${escapeHtml(hint)}</span>` : ''}
        <input
          type="${type}"
          id="${id}"
          name="${escapeHtml(name)}"
          value="${escapeHtml(value)}"
          placeholder="${escapeHtml(placeholder)}"
          autocomplete="${autocomplete}"
          ${pattern ? `pattern="${escapeHtml(pattern)}"` : ''}
          ${required ? 'required' : ''}
          ${idAttrs}
          data-error="${errId}"
          ${hint ? `aria-describedby="hint-${name}"` : ''}
        >
        <div id="${errId}" class="error-msg">Please enter a valid ${escapeHtml(label.toLowerCase())}.</div>
      </div>
    `;
  }

  function renderPasswordField({ name, label, value, hint, autocomplete }) {
    const id = `pf-${name}`;
    return `
      <div class="field">
        <label for="${id}">${escapeHtml(label)}</label>
        ${hint ? `<span id="hint-${name}" class="hint">${escapeHtml(hint)}</span>` : ''}
        <div class="input-with-action">
          <input
            type="password"
            id="${id}"
            name="${escapeHtml(name)}"
            data-secret="1"
            value="${escapeHtml(value)}"
            autocomplete="${autocomplete}"
            ${hint ? `aria-describedby="hint-${name}"` : ''}
          >
          <button type="button" class="btn-secondary btn-sm" data-toggle-secret="${id}" aria-pressed="false" aria-label="Show ${escapeHtml(label)}">
            Show
          </button>
        </div>
      </div>
    `;
  }

  function renderSkillsEditor() {
    const skills = String(draft.fields.SKILLS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const chips = skills
      .map(
        (s, i) => `
          <span class="skill-chip">
            <span>${escapeHtml(s)}</span>
            <button type="button" data-remove-skill="${i}" aria-label="Remove ${escapeHtml(s)}">&times;</button>
          </span>
        `
      )
      .join('');

    return `
      <div class="field">
        <label for="pf-SKILL_INPUT">What are your top technical skills? <span aria-hidden="true">*</span></label>
        <span id="hint-SKILLS" class="hint">Type a skill and press Enter (or paste comma-separated skills). Stored cleanly in SKILLS.</span>
        <div class="input-with-action">
          <input type="text" id="pf-SKILL_INPUT" placeholder="e.g. Python, React, FastAPI, LangChain" aria-describedby="hint-SKILLS">
          <button type="button" id="btn-add-skill" class="btn-secondary btn-sm">Add</button>
        </div>
        <input type="hidden" name="SKILLS" id="pf-SKILLS" value="${escapeHtml(draft.fields.SKILLS)}" required data-error="err-SKILLS">
        <div class="chip-list" id="skill-chips">${chips}</div>
        <div id="err-SKILLS" class="error-msg">Add at least one skill.</div>
      </div>
    `;
  }

  function renderStep0() {
    return `
      <div data-step-panel="0" ${mode === 'wizard' && step !== 0 ? 'hidden' : ''}>
        <h2 class="card-title" tabindex="-1">Step 1 — Who is this profile for?</h2>
        <p class="card-subtitle" style="margin-block-end: 14px;">Basic identity details used to auto-fill application forms and cold emails.</p>
        ${
          draft.isNew
            ? renderField({
                name: '__displayName',
                label: 'Profile label in this app',
                value: draft.displayName,
                required: true,
                placeholder: 'e.g. Anjali - Backend Roles',
                hint: 'Used to name this isolated profile workspace and its browser sessions.',
              })
            : ''
        }
        <div class="form-grid">
          ${renderField({
            name: 'NAME',
            label: 'What is your full name?',
            value: draft.fields.NAME,
            required: true,
            autocomplete: 'name',
            placeholder: 'e.g. Aarav Kulkarni',
          })}
          ${renderField({
            name: 'EMAIL',
            label: 'Which email should recruiters contact?',
            value: draft.fields.EMAIL,
            type: 'email',
            required: true,
            autocomplete: 'email',
            isIdentifier: true,
            placeholder: 'you@gmail.com',
          })}
          ${renderField({
            name: 'PHONE',
            label: 'Phone number (with country code)',
            value: draft.fields.PHONE,
            type: 'tel',
            required: true,
            autocomplete: 'tel',
            placeholder: '+91 9876543210',
          })}
          ${renderField({
            name: 'LOCATION',
            label: 'Current city & country',
            value: draft.fields.LOCATION,
            required: true,
            placeholder: 'Pune, India',
          })}
          ${renderField({
            name: 'DOB',
            label: 'Date of birth (DD/MM/YYYY)',
            value: draft.fields.DOB,
            placeholder: '15/08/2002',
            hint: 'Asked by some Indian ATS forms.',
          })}
          <div class="field">
            <label for="pf-GENDER">Gender preference (for portals that ask)</label>
            <select id="pf-GENDER" name="GENDER">
              ${['Prefer not to say', 'Male', 'Female', 'Non-binary']
                .map(
                  (opt) =>
                    `<option value="${opt}" ${draft.fields.GENDER === opt ? 'selected' : ''}>${opt}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>
      </div>
    `;
  }

  function renderStep1() {
    const expPills = EXP_PRESETS.map(
      (p) =>
        `<button type="button" class="choice-pill ${draft.fields.YEARS_EXPERIENCE === p ? 'is-selected' : ''}" data-preset-field="YEARS_EXPERIENCE" data-preset-val="${escapeHtml(p)}">${escapeHtml(p)}</button>`
    ).join('');

    const highlightInputs = draft.highlightsList
      .map(
        (val, idx) => `
          <div class="field" style="margin-block-end: 8px;">
            <label for="pf-HL-${idx}">Achievement #${idx + 1}</label>
            <input type="text" id="pf-HL-${idx}" data-highlight-idx="${idx}" value="${escapeHtml(val)}" placeholder="e.g. Built FastAPI RAG search serving 5k queries/day">
          </div>
        `
      )
      .join('');

    return `
      <div data-step-panel="1" ${mode === 'wizard' && step !== 1 ? 'hidden' : ''}>
        <h2 class="card-title" tabindex="-1">Step 2 — Experience, Skills & Achievements</h2>
        <p class="card-subtitle" style="margin-block-end: 14px;">Powers your cover letters, chatbot answers, and Gemini cold emails.</p>
        <div class="form-grid">
          ${renderField({
            name: 'CURRENT_ROLE',
            label: 'Current or target role headline',
            value: draft.fields.CURRENT_ROLE,
            required: true,
            placeholder: 'Python & AI Developer at Acme (Pune)',
          })}
          ${renderField({
            name: 'COMPANY',
            label: 'Current / recent company (or Freelance / Student)',
            value: draft.fields.COMPANY,
            placeholder: 'Acme Labs',
          })}
          ${renderField({
            name: 'EDUCATION',
            label: 'Highest degree, college & CGPA',
            value: draft.fields.EDUCATION,
            required: true,
            placeholder: 'B.E. in Computer Engineering, SPPU (CGPA: 8.65 / 10)',
          })}
          ${renderField({
            name: 'EDUCATION_START',
            label: 'Course start date',
            value: draft.fields.EDUCATION_START,
            placeholder: '14 Nov 2022',
            hint: 'Used for degree start date questions.',
          })}
          ${renderField({
            name: 'EDUCATION_END',
            label: 'Course end / graduation date',
            value: draft.fields.EDUCATION_END,
            placeholder: '2 Jul 2026',
            hint: 'Used for graduation / course end date questions.',
          })}
        </div>

        <div class="field">
          <label for="pf-YEARS_EXPERIENCE">How much experience do you have?</label>
          <span class="hint">Quick picks or type freely. Numeric chatbot answer preview: <strong id="years-num-preview">${computeYearsNumber(draft.fields.YEARS_EXPERIENCE)}</strong> year(s)</span>
          <div class="pill-group" style="margin-block-end: 6px;">${expPills}</div>
          <input type="text" id="pf-YEARS_EXPERIENCE" name="YEARS_EXPERIENCE" value="${escapeHtml(draft.fields.YEARS_EXPERIENCE)}" placeholder="1 year professional plus internships">
        </div>

        ${renderSkillsEditor()}

        <fieldset class="clean-fieldset">
          <legend>Up to 5 resume highlights (with numbers or impact)</legend>
          <span class="hint" style="display:block; margin-block-end: 10px;">Each line is automatically joined with <code>||</code> in <code>.env</code> for Wellfound cover letters & Gemini answers.</span>
          ${highlightInputs}
        </fieldset>
      </div>
    `;
  }

  function renderChipField({ fieldName, label, hint, placeholder, suggestions = [] }) {
    const items = String(draft.fields[fieldName] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const chips = items
      .map(
        (s, i) => `
          <span class="skill-chip">
            <span>${escapeHtml(s)}</span>
            <button type="button" data-chip-remove="${fieldName}:${i}" aria-label="Remove ${escapeHtml(s)}">&times;</button>
          </span>
        `
      )
      .join('');
    const suggPills = suggestions
      .filter((s) => !items.some((x) => x.toLowerCase() === s.toLowerCase()))
      .map(
        (s) =>
          `<button type="button" class="choice-pill" data-chip-suggest="${fieldName}:${escapeHtml(s)}">+ ${escapeHtml(s)}</button>`
      )
      .join('');

    return `
      <div class="field">
        <label for="pf-CHIP-${fieldName}">${escapeHtml(label)}</label>
        ${hint ? `<span class="hint">${escapeHtml(hint)}</span>` : ''}
        ${suggPills ? `<div class="pill-group" style="margin-block-end: 6px;">${suggPills}</div>` : ''}
        <div class="input-with-action">
          <input type="text" id="pf-CHIP-${fieldName}" data-chip-input="${fieldName}" placeholder="${escapeHtml(placeholder)}">
          <button type="button" class="btn-secondary btn-sm" data-chip-add="${fieldName}">Add</button>
        </div>
        <div class="chip-list">${chips}</div>
      </div>
    `;
  }

  function renderStep2() {
    const noticePills = NOTICE_PRESETS.map(
      (p) =>
        `<button type="button" class="choice-pill ${draft.fields.NOTICE_PERIOD === p ? 'is-selected' : ''}" data-preset-field="NOTICE_PERIOD" data-preset-val="${escapeHtml(p)}">${escapeHtml(p)}</button>`
    ).join('');
    const searchExpPills = SEARCH_EXP_PRESETS.map(
      (p) =>
        `<button type="button" class="choice-pill ${String(draft.fields.JOB_EXPERIENCE || '') === p.value ? 'is-selected' : ''}" data-preset-field="JOB_EXPERIENCE" data-preset-val="${escapeHtml(p.value)}">${escapeHtml(p.label)}</button>`
    ).join('');

    return `
      <div data-step-panel="2" ${mode === 'wizard' && step !== 2 ? 'hidden' : ''}>
        <h2 class="card-title" tabindex="-1">Step 3 — Job Search Preferences, Salary & Links</h2>
        <p class="card-subtitle" style="margin-block-end: 14px;">Custom roles and locations build dynamic Naukri, Indeed & Wellfound searches alongside the built-in static links.</p>

        <fieldset class="clean-fieldset">
          <legend>Custom Job Search Preferences (Optional — keeps static searches too)</legend>
          ${renderChipField({
            fieldName: 'JOB_ROLES',
            label: 'Which job roles or keywords should we search & apply for?',
            hint: 'Add roles like AI Developer, Python Developer, Backend Developer. Also updates title matching.',
            placeholder: 'Type a role and press Enter (e.g. GenAI Developer)',
            suggestions: ROLE_SUGGESTIONS,
          })}
          ${renderChipField({
            fieldName: 'JOB_LOCATIONS',
            label: 'Preferred job locations (or Remote)',
            hint: 'Generates location-targeted search links in addition to general searches.',
            placeholder: 'e.g. Hyderabad, Pune, Remote',
            suggestions: LOC_SUGGESTIONS,
          })}
          <div class="field" style="margin-block-end: 4px;">
            <label for="pf-JOB_EXPERIENCE">Naukri experience filter (years)</label>
            <div class="pill-group" style="margin-block-end: 6px;">${searchExpPills}</div>
            <input type="text" id="pf-JOB_EXPERIENCE" name="JOB_EXPERIENCE" value="${escapeHtml(draft.fields.JOB_EXPERIENCE)}" placeholder="0,1 (or leave empty for any)">
          </div>
        </fieldset>

        <div class="field">
          <label for="pf-NOTICE_PERIOD">How soon can you join? <span aria-hidden="true">*</span></label>
          <div class="pill-group" style="margin-block-end: 6px;">${noticePills}</div>
          <input type="text" id="pf-NOTICE_PERIOD" name="NOTICE_PERIOD" value="${escapeHtml(draft.fields.NOTICE_PERIOD)}" required data-error="err-NOTICE_PERIOD">
          <div id="err-NOTICE_PERIOD" class="error-msg">Notice period is required.</div>
        </div>

        <div class="form-grid">
          ${renderField({
            name: 'CURRENT_CTC',
            label: 'Current CTC (in Lakhs / LPA)',
            value: draft.fields.CURRENT_CTC,
            required: true,
            placeholder: '0 or 3.5',
            hint: 'Enter Lakhs only (e.g. 0 or 4.2), NOT rupees like 420000.',
          })}
          ${renderField({
            name: 'EXPECTED_CTC',
            label: 'Expected CTC (in Lakhs / LPA)',
            value: draft.fields.EXPECTED_CTC,
            required: true,
            placeholder: '6 or 8-12',
            hint: 'Enter Lakhs only (e.g. 6 or 8-12).',
          })}
        </div>

        ${renderField({
          name: 'WORK_AUTH',
          label: 'Work authorization statement',
          value: draft.fields.WORK_AUTH,
        })}

        <div class="form-grid">
          ${renderField({
            name: 'GITHUB_URL',
            label: 'GitHub profile URL',
            value: draft.fields.GITHUB_URL,
            type: 'url',
            isIdentifier: true,
            placeholder: 'https://github.com/handle',
          })}
          ${renderField({
            name: 'LINKEDIN_URL',
            label: 'LinkedIn profile URL',
            value: draft.fields.LINKEDIN_URL,
            type: 'url',
            isIdentifier: true,
            placeholder: 'https://www.linkedin.com/in/handle/',
          })}
          ${renderField({
            name: 'PORTFOLIO_URL',
            label: 'Portfolio website URL',
            value: draft.fields.PORTFOLIO_URL,
            type: 'url',
            isIdentifier: true,
            placeholder: 'https://yourportfolio.com/',
          })}
        </div>
      </div>
    `;
  }

  function renderStep3() {
    const resumeStatus = draft.pendingPdf
      ? `Queued for upload: ${draft.pendingPdf.filename}`
      : draft.fields.RESUME_FILE
      ? `Linked file: ${draft.fields.RESUME_FILE}`
      : 'No resume PDF uploaded yet';

    return `
      <div data-step-panel="3" ${mode === 'wizard' && step !== 3 ? 'hidden' : ''}>
        <h2 class="card-title" tabindex="-1">Step 4 — Resume PDF & Portal Credentials</h2>
        <p class="card-subtitle" style="margin-block-end: 14px;">Credentials stay strictly inside your local profile <code>.env</code> file on this PC.</p>

        <div class="field">
          <label for="pf-resume-input">Resume PDF (.pdf)</label>
          <div class="dropzone" id="resume-dropzone">
            <div>
              <strong id="resume-status-text">${escapeHtml(resumeStatus)}</strong>
              <div class="hint">Uploaded directly into this profile's isolated folder and linked to <code>RESUME_FILE</code>.</div>
            </div>
            <div>
              <input type="file" id="pf-resume-input" accept="application/pdf,.pdf" class="visually-hidden">
              <button type="button" id="btn-pick-pdf" class="btn-secondary btn-sm">Choose PDF</button>
            </div>
          </div>
        </div>

        <div class="form-grid">
          ${renderField({
            name: 'GOOGLE_EMAIL',
            label: 'Google email used for Naukri login',
            value: draft.fields.GOOGLE_EMAIL || draft.fields.EMAIL,
            type: 'email',
            isIdentifier: true,
            autocomplete: 'username',
            hint: 'Defaults to your contact email if left unchanged.',
          })}
          ${renderPasswordField({
            name: 'GOOGLE_PASSWORD',
            label: 'Google password (for automated Naukri sign-in)',
            value: draft.secrets.GOOGLE_PASSWORD,
            autocomplete: 'current-password',
            hint: draft.hasExistingPassword ? 'Saved locally. Leave masked to keep unchanged, or type a new one.' : 'Stored only in local .env.',
          })}
        </div>

        <div class="form-grid">
          ${renderField({
            name: 'NAUKRI_PROFILE_URL',
            label: 'Naukri profile page URL',
            value: draft.fields.NAUKRI_PROFILE_URL,
            type: 'url',
            isIdentifier: true,
          })}
          ${renderPasswordField({
            name: 'GEMINI_KEY',
            label: 'Optional: Google Gemini API key',
            value: draft.secrets.GEMINI_KEY,
            autocomplete: 'off',
            hint: draft.hasExistingGeminiKey ? 'Key saved. Leave masked to keep it.' : 'Used for unfamiliar application questions & AI cold emails.',
          })}
        </div>
      </div>
    `;
  }

  function renderStep4() {
    const summaryRows = [
      ['Profile Name', draft.isNew ? draft.displayName || draft.fields.NAME : draft.displayName],
      ['Candidate', `${draft.fields.NAME} (${draft.fields.EMAIL})`],
      ['Role & Location', `${draft.fields.CURRENT_ROLE} · ${draft.fields.LOCATION}`],
      ['Experience', `${draft.fields.YEARS_EXPERIENCE} (numeric: ${computeYearsNumber(draft.fields.YEARS_EXPERIENCE)})`],
      ['CTC (Lakhs)', `Current ${draft.fields.CURRENT_CTC} LPA -> Expected ${draft.fields.EXPECTED_CTC} LPA`],
      ['Notice Period', draft.fields.NOTICE_PERIOD],
      ['Skills', draft.fields.SKILLS],
      ['Achievements', `${draft.highlightsList.filter((x) => x.trim()).length} highlight(s)`],
      ['Resume PDF', draft.pendingPdf ? draft.pendingPdf.filename : draft.fields.RESUME_FILE || 'Not selected'],
    ];

    return `
      <div data-step-panel="4" ${mode === 'wizard' && step !== 4 ? 'hidden' : ''}>
        <h2 class="card-title" tabindex="-1">Step 5 — Review & Save Profile</h2>
        <p class="card-subtitle" style="margin-block-end: 14px;">Verify your answers below, then save to generate this profile's <code>.env</code>.</p>

        <div class="table-wrapper" style="margin-block-end: 14px;">
          <table class="data-table">
            <tbody>
              ${summaryRows
                .map(
                  ([k, v]) => `
                    <tr>
                      <th scope="row" style="width: 180px;">${escapeHtml(k)}</th>
                      <td>${escapeHtml(v)}</td>
                    </tr>
                  `
                )
                .join('')}
            </tbody>
          </table>
        </div>

        <details id="env-preview-details">
          <summary style="cursor:pointer; font-weight:600; font-size:13px;">Preview generated .env (secrets masked)</summary>
          <pre id="env-preview-pre" class="env-preview-box">${escapeHtml(envPreviewText || 'Loading preview...')}</pre>
        </details>
      </div>
    `;
  }

  async function refreshEnvPreview(container) {
    syncHighlightsToField();
    try {
      const res = await api.previewEnv({
        profileId: draft.isNew ? null : draft.id,
        fields: draft.fields,
        secrets: draft.secrets,
      });
      envPreviewText = res.envPreview;
      const pre = container.querySelector('#env-preview-pre');
      if (pre) pre.textContent = envPreviewText;
    } catch (e) {}
  }

  function render() {
    ensureDraft(false);
    const { container, state, actions } = ctx;
    const isDefault = !draft.isNew && draft.id === 'default';

    const stepperHtml =
      mode === 'wizard'
        ? `
        <nav class="wizard-nav" aria-label="Profile builder steps">
          <ol class="step-tracker">
            ${STEPS.map(
              (s, i) => `
                <li>
                  <button type="button" class="step-btn ${i < step ? 'is-done' : ''}" data-step-idx="${i}" ${i === step ? 'aria-current="step"' : ''}>
                    <span class="step-num">0${i + 1}</span>
                    <span class="step-label">${escapeHtml(s.title)}</span>
                  </button>
                </li>
              `
            ).join('')}
          </ol>
        </nav>
      `
        : '';

    const footerHtml =
      mode === 'wizard'
        ? `
        <div class="wizard-footer">
          <div>
            ${
              step > 0
                ? '<button type="button" id="btn-prev-step" class="btn-secondary">Back</button>'
                : ''
            }
          </div>
          <div style="display:flex; gap:8px;">
            ${
              step < STEPS.length - 1
                ? '<button type="button" id="btn-next-step" class="btn-primary">Next Step</button>'
                : `<button type="submit" id="btn-save-profile" class="btn-primary">${draft.isNew ? 'Create Profile' : 'Save Changes'}</button>`
            }
          </div>
        </div>
      `
        : `
        <div class="wizard-footer">
          <span class="muted-note">Saving validates required fields and writes cleanly to <code>.env</code>.</span>
          <button type="submit" id="btn-save-profile" class="btn-primary">${draft.isNew ? 'Create Profile' : 'Save Changes'}</button>
        </div>
      `;

    container.innerHTML = `
      <header class="page-header">
        <div>
          <h1 class="page-title">${draft.isNew ? 'New Profile Builder' : `Profile Builder — ${escapeHtml(draft.displayName)}`}</h1>
          <p class="page-desc">Answer plain-English questions to build a complete, isolated <code>.env</code> profile.</p>
        </div>
        <div class="header-actions">
          <div class="segmented" role="group" aria-label="Editor layout">
            <button type="button" data-editor-mode="wizard" aria-pressed="${mode === 'wizard'}">Guided Steps</button>
            <button type="button" data-editor-mode="direct" aria-pressed="${mode === 'direct'}">All Fields</button>
          </div>
          <button type="button" id="btn-start-new" class="btn-secondary btn-sm">+ Create New Profile</button>
          ${
            !draft.isNew
              ? '<button type="button" id="btn-run-setup-check" class="btn-secondary btn-sm">Quick Check</button>'
              : ''
          }
          ${
            !draft.isNew && !isDefault
              ? '<button type="button" id="btn-delete-profile" class="btn-danger btn-sm">Delete Profile</button>'
              : ''
          }
        </div>
      </header>

      ${stepperHtml}

      <form id="profile-builder-form" class="panel" novalidate>
        ${renderStep0()}
        ${renderStep1()}
        ${renderStep2()}
        ${renderStep3()}
        ${renderStep4()}
        ${footerHtml}
      </form>
    `;

    // Wire mode switchers
    container.querySelectorAll('[data-editor-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        mode = b.dataset.editorMode;
        render();
        if (mode === 'direct') refreshEnvPreview(container);
      });
    });

    container.querySelector('#btn-start-new')?.addEventListener('click', () => {
      ensureDraft(true);
      render();
    });

    container.querySelector('#btn-run-setup-check')?.addEventListener('click', () => {
      actions.startRun({ kind: 'check-setup', mode: 'quick' });
    });

    container.querySelector('#btn-delete-profile')?.addEventListener('click', async () => {
      const ok = await actions.confirm(
        `Delete profile "${draft.displayName}"?`,
        'This deletes its isolated profiles/ folder, .env, saved browser logins, and CSV history. Your default root profile is untouched.'
      );
      if (!ok) return;
      try {
        await api.deleteProfile(draft.id);
        draft = null;
        loadedProfileKey = null;
        await actions.reloadProfiles('default');
        actions.toast('Profile deleted.');
        render();
      } catch (err) {
        actions.toast(err.message, true);
      }
    });

    // Stepper clicks
    container.querySelectorAll('[data-step-idx]').forEach((b) => {
      b.addEventListener('click', () => {
        step = Number(b.dataset.stepIdx);
        render();
        container.querySelector(`[data-step-panel="${step}"] h2`)?.focus();
        if (step === 4) refreshEnvPreview(container);
      });
    });

    // Input syncing + after-interaction validation
    const form = container.querySelector('#profile-builder-form');
    form.addEventListener('input', (e) => {
      const t = e.target;
      if (t.name === '__displayName') draft.displayName = t.value;
      else if (t.dataset.highlightIdx != null) {
        draft.highlightsList[Number(t.dataset.highlightIdx)] = t.value;
        syncHighlightsToField();
      } else if (t.dataset.secret) {
        draft.secrets[t.name] = t.value;
      } else if (t.name && t.name in draft.fields) {
        draft.fields[t.name] = t.value;
        if (t.name === 'YEARS_EXPERIENCE') {
          const prev = container.querySelector('#years-num-preview');
          if (prev) prev.textContent = computeYearsNumber(t.value);
        }
      }
      // Clear previous error on edit
      t.setCustomValidity('');
      t.classList.remove('is-invalid');
      t.setAttribute('aria-invalid', 'false');
      if (t.dataset.error) {
        document.getElementById(t.dataset.error)?.classList.remove('is-visible');
      }
    });

    form.addEventListener(
      'blur',
      (e) => {
        const el = e.target;
        if (!el.matches('input, select, textarea') || el.type === 'hidden') return;
        if (el.name === 'CURRENT_CTC' || el.name === 'EXPECTED_CTC') {
          const val = el.value.trim();
          const firstNum = Number(val.split('-')[0]);
          if (val && (!/^[\d.\-]+$/.test(val) || Number.isNaN(firstNum) || firstNum >= 100)) {
            el.setCustomValidity('Enter annual CTC in Lakhs (LPA), e.g. 4.5 or 12-15 — not rupees.');
          } else {
            el.setCustomValidity('');
          }
        }
        if (el.value.trim() && !el.checkValidity()) {
          el.classList.add('is-invalid');
          el.setAttribute('aria-invalid', 'true');
          if (el.dataset.error) {
            const box = document.getElementById(el.dataset.error);
            if (box) {
              box.textContent = el.validationMessage;
              box.classList.add('is-visible');
            }
          }
        }
      },
      true
    );

    // Preset pills
    form.querySelectorAll('[data-preset-field]').forEach((p) => {
      p.addEventListener('click', () => {
        const fieldName = p.dataset.presetField;
        const val = p.dataset.presetVal;
        draft.fields[fieldName] = val;
        render();
      });
    });

    // Skills chips add/remove
    const addSkillsFromInput = () => {
      const inp = container.querySelector('#pf-SKILL_INPUT');
      if (!inp || !inp.value.trim()) return;
      const current = String(draft.fields.SKILLS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const additions = inp.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const merged = [...new Set([...current, ...additions])];
      draft.fields.SKILLS = merged.join(', ');
      render();
    };
    container.querySelector('#btn-add-skill')?.addEventListener('click', addSkillsFromInput);
    container.querySelector('#pf-SKILL_INPUT')?.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        addSkillsFromInput();
      }
    });
    container.querySelectorAll('[data-remove-skill]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.removeSkill);
        const list = String(draft.fields.SKILLS || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        list.splice(idx, 1);
        draft.fields.SKILLS = list.join(', ');
        render();
      });
    });

    // Generic chip editors (JOB_ROLES, JOB_LOCATIONS)
    const addChipValue = (fieldName, rawVal) => {
      const additions = String(rawVal || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!additions.length) return;
      const cur = String(draft.fields[fieldName] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      draft.fields[fieldName] = [...new Set([...cur, ...additions])].join(', ');
      render();
    };
    container.querySelectorAll('[data-chip-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fieldName = btn.dataset.chipAdd;
        const inp = container.querySelector(`[data-chip-input="${fieldName}"]`);
        if (inp) addChipValue(fieldName, inp.value);
      });
    });
    container.querySelectorAll('[data-chip-input]').forEach((inp) => {
      inp.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          addChipValue(inp.dataset.chipInput, inp.value);
        }
      });
    });
    container.querySelectorAll('[data-chip-suggest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = btn.dataset.chipSuggest.indexOf(':');
        const fieldName = btn.dataset.chipSuggest.slice(0, idx);
        const val = btn.dataset.chipSuggest.slice(idx + 1);
        addChipValue(fieldName, val);
      });
    });
    container.querySelectorAll('[data-chip-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [fieldName, idxStr] = btn.dataset.chipRemove.split(':');
        const list = String(draft.fields[fieldName] || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        list.splice(Number(idxStr), 1);
        draft.fields[fieldName] = list.join(', ');
        render();
      });
    });

    // Secret visibility toggles
    container.querySelectorAll('[data-toggle-secret]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = document.getElementById(btn.dataset.toggleSecret);
        if (!inp) return;
        const showing = inp.type === 'text';
        inp.type = showing ? 'password' : 'text';
        btn.setAttribute('aria-pressed', String(!showing));
        btn.textContent = showing ? 'Show' : 'Hide';
      });
    });

    // PDF Upload
    const handlePdfFile = async (file) => {
      if (!file) return;
      if (!file.name.toLowerCase().endsWith('.pdf')) {
        actions.toast('Please choose a PDF file (.pdf).', true);
        return;
      }
      const reader = new FileReader();
      reader.onload = async () => {
        const base64 = String(reader.result || '').split(',')[1] || '';
        if (draft.isNew) {
          draft.pendingPdf = { filename: file.name, base64 };
          draft.fields.RESUME_FILE = file.name;
          actions.toast(`PDF "${file.name}" ready to save with profile.`);
          render();
        } else {
          try {
            const res = await api.uploadResume(draft.id, { filename: file.name, base64 });
            draft.fields.RESUME_FILE = res.resume.filename;
            await actions.reloadProfiles(draft.id);
            actions.toast(`Uploaded ${res.resume.filename}`);
            render();
          } catch (err) {
            actions.toast(err.message, true);
          }
        }
      };
      reader.readAsDataURL(file);
    };

    const fileInput = container.querySelector('#pf-resume-input');
    const dropzone = container.querySelector('#resume-dropzone');
    container.querySelector('#btn-pick-pdf')?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', (e) => handlePdfFile(e.target.files?.[0]));
    if (dropzone) {
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('is-drag');
      });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-drag'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-drag');
        handlePdfFile(e.dataTransfer?.files?.[0]);
      });
    }

    // Navigation buttons
    container.querySelector('#btn-prev-step')?.addEventListener('click', () => {
      step = Math.max(0, step - 1);
      render();
      container.querySelector(`[data-step-panel="${step}"] h2`)?.focus();
    });

    container.querySelector('#btn-next-step')?.addEventListener('click', () => {
      if (!validateStepFields(container)) return;
      step = Math.min(STEPS.length - 1, step + 1);
      render();
      container.querySelector(`[data-step-panel="${step}"] h2`)?.focus();
      if (step === 4) refreshEnvPreview(container);
    });

    if (step === 4 || mode === 'direct') {
      container.querySelector('#env-preview-details')?.addEventListener('toggle', (e) => {
        if (e.target.open) refreshEnvPreview(container);
      });
    }

    // Submit / Save
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (mode === 'wizard') {
        // Validate every step 0..3 so submitting from Step 5 catches missing earlier fields cleanly
        for (let s = 0; s < STEPS.length - 1; s++) {
          const panel = container.querySelector(`[data-step-panel="${s}"]`);
          if (!panel) continue;
          let bad = null;
          for (const el of panel.querySelectorAll('input, select, textarea')) {
            if (el.disabled || el.type === 'hidden') continue;
            if (el.name === 'CURRENT_CTC' || el.name === 'EXPECTED_CTC') {
              const val = el.value.trim();
              const firstNum = Number(val.split('-')[0]);
              if (val && (!/^[\d.\-]+$/.test(val) || Number.isNaN(firstNum) || firstNum >= 100)) {
                el.setCustomValidity('Enter annual CTC in Lakhs (LPA), e.g. 4.5 or 12-15 — not rupees.');
              } else {
                el.setCustomValidity('');
              }
            }
            if (!el.checkValidity()) {
              bad = el;
              break;
            }
          }
          if (!bad && s === 1 && !String(draft.fields.SKILLS || '').trim()) {
            bad = panel.querySelector('#pf-SKILL_INPUT');
          }
          if (bad) {
            step = s;
            render();
            validateStepFields(container);
            actions.toast(`Please complete Step ${s + 1} (${STEPS[s].title}) before saving.`, true);
            return;
          }
        }
      } else if (!validateStepFields(container)) {
        return;
      }
      syncHighlightsToField();
      if (!draft.fields.GOOGLE_EMAIL && draft.fields.EMAIL) {
        draft.fields.GOOGLE_EMAIL = draft.fields.EMAIL;
      }

      const saveBtn = container.querySelector('#btn-save-profile');
      if (saveBtn) saveBtn.disabled = true;

      try {
        let savedId = draft.id;
        if (draft.isNew) {
          const res = await api.createProfile({
            displayName: draft.displayName || draft.fields.NAME,
            fields: draft.fields,
            secrets: draft.secrets,
            setActive: true,
          });
          savedId = res.profile.id;
          if (draft.pendingPdf) {
            await api.uploadResume(savedId, draft.pendingPdf);
          }
          actions.toast(`Created isolated profile "${res.profile.displayName}".`);
        } else {
          await api.updateProfile(draft.id, {
            displayName: draft.displayName,
            fields: draft.fields,
            secrets: draft.secrets,
          });
          actions.toast('Profile saved to .env.');
        }

        draft = null;
        loadedProfileKey = null;
        await actions.reloadProfiles(savedId);
        render();
      } catch (err) {
        if (err.validationErrors) {
          const firstKey = Object.keys(err.validationErrors)[0];
          actions.toast(`${firstKey}: ${err.validationErrors[firstKey]}`, true);
        } else {
          actions.toast(err.message, true);
        }
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });
  }

  return {
    render,
    startNewProfile() {
      ensureDraft(true);
      render();
    },
    resetForProfileSwitch() {
      draft = null;
      loadedProfileKey = null;
    },
  };
}
