import { api } from '../api.js';
import { escapeHtml } from '../icons.js';

const CITIES = ['', 'Bengaluru', 'Hyderabad', 'Pune', 'Mumbai', 'Delhi NCR', 'Chennai', 'Kolkata', 'Ahmedabad', 'Remote'];
const WA_STATUSES = ['new', 'drafted', 'sent', 'replied', 'skipped', 'invalid'];
const DEFAULT_SKIP_WORDS = 'unpaid, commission only, internship fee, registration fee, training fee, mlm, telecaller';
const DEFAULT_WA_TEMPLATE =
  "Hi {firstName}, I saw your LinkedIn post about the {role} opening{atCompany}. I'm {myName} ({years} exp, {skills}). Sharing my resume for your consideration!";

export function createOutreachController(ctx) {
  let contacts = [];
  let limits = { waDailyCap: 15, scanDailyCap: 40, waSentToday: 0, scannedToday: 0 };
  let loadedProfileId = null;

  let filterMode = 'all'; // 'all' | 'wa' | 'email' | 'followup' | 'replied'
  let searchQuery = '';
  let waMode = 'draft'; // 'draft' | 'live' — Draft is safe default
  let waDailyLimit = 10;
  let waAttachResume = true;
  let waUseAi = true;
  let waTemplate = DEFAULT_WA_TEMPLATE;

  let scanRoles = '';
  let scanCity = '';
  let scanFocus = 'both';
  let scanSkipWords = DEFAULT_SKIP_WORDS;
  let scanTarget = 15;

  let manualOpen = false;
  let manualForm = { name: '', phone: '', email: '', role: '', company: '', city: '' };

  async function refreshData(profileId) {
    const res = await api.getOutreachContacts(profileId);
    contacts = res.contacts || [];
    limits = res.limits || limits;
    loadedProfileId = profileId;
  }

  function filteredContacts() {
    return contacts.filter((c) => {
      if (filterMode === 'wa' && (!c.phone || ['sent', 'skipped', 'invalid'].includes(c.waStatus))) return false;
      if (filterMode === 'email' && !c.email) return false;
      if (filterMode === 'followup' && !c.followUpDue) return false;
      if (filterMode === 'replied' && c.waStatus !== 'replied' && c.emailStatus !== 'replied') return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${c.name} ${c.role} ${c.company} ${c.city} ${c.phone} ${c.email}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  async function render(forceRefresh = false) {
    const { container, state, actions } = ctx;
    const profile = state.activeProfileDetail;
    if (!profile) return;

    if (!scanRoles && loadedProfileId !== profile.id) {
      scanRoles = profile.fields?.JOB_ROLES || profile.fields?.CURRENT_ROLE || 'Python Developer';
    }

    if (forceRefresh || loadedProfileId !== profile.id) {
      try {
        await refreshData(profile.id);
      } catch (err) {
        actions.toast(err.message, true);
        return;
      }
    }

    const liSaved = Boolean(profile.sessions?.linkedin);
    const waSaved = Boolean(profile.sessions?.whatsapp);
    const hasGemini = Boolean(profile.secrets?.hasGeminiKey);

    const activeScanRun = state.runs.find((r) => r.profileId === profile.id && r.kind === 'linkedin-scan' && r.status === 'running');
    const activeWaRun = state.runs.find((r) => r.profileId === profile.id && r.kind === 'whatsapp' && r.status === 'running');

    const waReadyContacts = contacts.filter((c) => c.phone && c.waStatus === 'new');
    const emailReadyContacts = contacts.filter((c) => c.email && c.emailStatus === 'new');
    const followUpDueCount = contacts.filter((c) => c.followUpDue).length;

    const visibleList = filteredContacts();
    const scanPct = Math.min(100, Math.round((limits.scannedToday / Math.max(1, limits.scanDailyCap)) * 100));
    const waPct = Math.min(100, Math.round((limits.waSentToday / Math.max(1, limits.waDailyCap)) * 100));

    const rowsHtml = visibleList.length
      ? visibleList
          .map(
            (c) => `
          <tr>
            <td>
              <div><strong>${escapeHtml(c.name || 'Recruiter')}</strong>${c.followUpDue ? ' <span class="status-pill is-warn">3d Follow-up</span>' : ''}</div>
              <div class="muted-note">${escapeHtml([c.role, c.company].filter(Boolean).join(' · ') || 'Hiring Post')}</div>
              ${c.postUrl ? `<a href="${escapeHtml(c.postUrl)}" target="_blank" rel="noopener noreferrer" class="btn-link">View Post</a>` : ''}
            </td>
            <td>${escapeHtml(c.city || '—')}</td>
            <td>
              ${
                c.phone
                  ? `<div><code>${escapeHtml(c.phone)}</code></div>
                     <div style="display:flex; gap:6px; align-items:center; margin-top:4px; flex-wrap:wrap;">
                       <select data-wa-status="${escapeHtml(c.id)}" aria-label="WhatsApp status" style="min-block-size:28px; font-size:12px; padding:2px 6px;">
                         ${WA_STATUSES.map((s) => `<option value="${s}" ${c.waStatus === s ? 'selected' : ''}>${s}</option>`).join('')}
                       </select>
                       <button type="button" class="btn-secondary btn-sm" data-wa-single="${escapeHtml(c.id)}">${c.followUpDue ? 'Follow Up' : 'Draft WA'}</button>
                     </div>`
                  : '<span class="muted-note">—</span>'
              }
            </td>
            <td>
              ${
                c.email
                  ? `<div><code>${escapeHtml(c.email)}</code></div>
                     <div class="muted-note">Status: ${escapeHtml(c.emailStatus || 'new')}</div>`
                  : '<span class="muted-note">—</span>'
              }
            </td>
            <td>
              <button type="button" class="btn-danger btn-sm" data-del-contact="${escapeHtml(c.id)}">Remove</button>
            </td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="muted-note">No contacts match this view yet. Run a LinkedIn Hiring Post Scan, import CSV, or add one manually.</td></tr>';

    container.innerHTML = `
      <header class="page-header">
        <div>
          <h1 class="page-title">Recruiter Outreach</h1>
          <p class="page-desc">Scan Indian & global LinkedIn hiring posts for recruiter contacts, route emails to Cold Email Studio, and outreach safely on WhatsApp.</p>
        </div>
        <div class="header-actions">
          <span class="status-pill">${state.browserMode === 'external' ? 'Mode: My Chrome (CDP)' : 'Mode: Internal Chrome'}</span>
          <span class="status-pill ${liSaved ? 'is-ok' : 'is-warn'}"><span class="dot ${liSaved ? 'dot-ok' : 'dot-warn'}"></span>${liSaved ? 'LinkedIn Saved' : 'LinkedIn Login Needed'}</span>
          <span class="status-pill ${waSaved ? 'is-ok' : 'is-warn'}"><span class="dot ${waSaved ? 'dot-ok' : 'dot-warn'}"></span>${waSaved ? 'WhatsApp Saved' : 'WhatsApp QR Needed'}</span>
          <button type="button" id="btn-li-login" class="btn-secondary btn-sm">Login LinkedIn</button>
          <button type="button" id="btn-wa-login" class="btn-secondary btn-sm">Scan WhatsApp QR</button>
        </div>
      </header>

      <div class="banner is-warn" role="status">
        <div>
          <strong>Account Safety Shield Active:</strong>
          <span class="muted-note">
            WhatsApp defaults to <strong>Draft &amp; Review</strong> (never sends without your click; Live capped at ${limits.waDailyCap}/day with 60–120s gaps). LinkedIn scanner pauses gently and aborts immediately on checkpoints. Posts without phone numbers feed directly into <strong>Cold Email Studio</strong>.
          </span>
        </div>
      </div>

      <section class="meters-grid" style="grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); margin-bottom: 16px;">
        <div class="meter-card">
          <div class="meter-top">
            <span class="meter-label">LINKEDIN POSTS TODAY</span>
            <span class="meter-val">${limits.scannedToday} / ${limits.scanDailyCap}</span>
          </div>
          <div class="meter-track"><div class="meter-fill" style="width:${scanPct}%"></div></div>
        </div>
        <div class="meter-card">
          <div class="meter-top">
            <span class="meter-label">WHATSAPP OUTREACH TODAY</span>
            <span class="meter-val">${limits.waSentToday} / ${limits.waDailyCap}</span>
          </div>
          <div class="meter-track"><div class="meter-fill" style="width:${waPct}%"></div></div>
        </div>
      </section>

      <div class="grid-2" style="margin-bottom: 16px;">
        <section class="panel">
          <div class="card-head">
            <div>
              <h2 class="card-title">1. LinkedIn Hiring Post Finder</h2>
              <p class="card-subtitle">Reads public content search only (never automates DMs). Max 20 contacts/run.</p>
            </div>
          </div>
          <form id="li-scan-form">
            <div class="field">
              <label for="li-roles">Target Role Keywords (comma-separated)</label>
              <input type="text" id="li-roles" value="${escapeHtml(scanRoles)}" placeholder="Python Developer, GenAI Engineer">
            </div>
            <div class="grid-2">
              <div class="field">
                <label for="li-city">City / Market</label>
                <select id="li-city">
                  ${CITIES.map((c) => `<option value="${escapeHtml(c)}" ${scanCity === c ? 'selected' : ''}>${escapeHtml(c || 'All Cities / Global')}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="li-focus">Extract Priority</label>
                <select id="li-focus">
                  <option value="both" ${scanFocus === 'both' ? 'selected' : ''}>WhatsApp Phone + Email</option>
                  <option value="whatsapp" ${scanFocus === 'whatsapp' ? 'selected' : ''}>WhatsApp Phone (India)</option>
                  <option value="email" ${scanFocus === 'email' ? 'selected' : ''}>Recruiter Emails</option>
                </select>
              </div>
            </div>
            <div class="grid-2">
              <div class="field">
                <label for="li-target">Max Contacts This Scan (1–20)</label>
                <input type="number" id="li-target" min="1" max="20" value="${scanTarget}">
              </div>
              <div class="field">
                <label for="li-skip">Skip Spam Words</label>
                <input type="text" id="li-skip" value="${escapeHtml(scanSkipWords)}">
              </div>
            </div>
            <div class="card-actions">
              ${
                activeScanRun
                  ? '<button type="button" id="btn-stop-li-scan" class="btn-danger">Stop LinkedIn Scan</button>'
                  : '<button type="submit" class="btn-primary">Scan Hiring Posts</button>'
              }
            </div>
          </form>
        </section>

        <section class="panel">
          <div class="card-head">
            <div>
              <h2 class="card-title">2. WhatsApp Web Sender (${waReadyContacts.length} Ready)</h2>
              <p class="card-subtitle">Attaches <code>${escapeHtml(profile.completeness?.resumeFilename || 'resume.pdf')}</code> cleanly via Playwright.</p>
            </div>
            <div class="segmented" role="group" aria-label="WhatsApp send mode">
              <button type="button" data-wa-mode="draft" aria-pressed="${waMode === 'draft'}">Draft &amp; Review</button>
              <button type="button" data-wa-mode="live" aria-pressed="${waMode === 'live'}">Live Auto-Send</button>
            </div>
          </div>

          <div class="field">
            <label for="wa-template">Message Template</label>
            <textarea id="wa-template" rows="3">${escapeHtml(waTemplate)}</textarea>
            <p class="muted-note">Placeholders: <code>{firstName}</code>, <code>{role}</code>, <code>{atCompany}</code>, <code>{myName}</code>, <code>{years}</code>, <code>{skills}</code></p>
          </div>

          <div class="grid-2" style="align-items: center;">
            <div class="field">
              <label for="wa-cap">Daily Live Cap (Hard Max 15)</label>
              <input type="number" id="wa-cap" min="1" max="15" value="${waDailyLimit}">
            </div>
            <div style="display:flex; flex-direction:column; gap:6px;">
              <label class="checkbox-row">
                <input type="checkbox" id="wa-attach-resume" ${waAttachResume ? 'checked' : ''}>
                <span>Attach Resume PDF after text</span>
              </label>
              <label class="checkbox-row">
                <input type="checkbox" id="wa-use-ai" ${waUseAi && hasGemini ? 'checked' : ''} ${hasGemini ? '' : 'disabled'}>
                <span>Personalize with Gemini ${hasGemini ? '' : '(No Key)'}</span>
              </label>
            </div>
          </div>

          <div class="card-actions" style="justify-content:space-between; align-items:center;">
            <span class="muted-note">${waMode === 'draft' ? 'Safe default: pauses for you to click Send.' : '60–120s human gaps enforced.'}</span>
            ${
              activeWaRun
                ? '<button type="button" id="btn-stop-wa" class="btn-danger">Stop WhatsApp</button>'
                : `<button type="button" id="btn-start-wa" class="${waMode === 'live' ? 'btn-primary' : 'btn-secondary'}" ${!waReadyContacts.length ? 'disabled' : ''}>
                    ${waMode === 'live' ? `Auto-Send (${Math.min(waReadyContacts.length, Math.max(0, waDailyLimit - limits.waSentToday))})` : `Open Draft Batch (${waReadyContacts.length})`}
                   </button>`
            }
          </div>
        </section>
      </div>

      <section class="panel">
        <div class="card-head" style="flex-wrap:wrap; gap:10px;">
          <div>
            <h2 class="card-title">3. Recruiter Contacts Vault (${contacts.length})</h2>
            <p class="card-subtitle">Deduplicated per profile in <code>outreach-contacts.json</code>.</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" id="btn-send-to-email-studio" class="btn-primary btn-sm" ${!emailReadyContacts.length ? 'disabled' : ''}>
              Send ${emailReadyContacts.length} Email Contact(s) in Cold Email Studio
            </button>
            <button type="button" id="btn-toggle-manual" class="btn-secondary btn-sm">+ Add Contact</button>
            <label class="btn-secondary btn-sm" style="cursor:pointer; display:inline-flex; align-items:center;">
              Import CSV
              <input type="file" id="outreach-csv-file" accept=".csv,text/csv" hidden>
            </label>
            <button type="button" id="btn-export-contacts" class="btn-ghost btn-sm">Export CSV</button>
          </div>
        </div>

        ${
          manualOpen
            ? `<form id="manual-contact-form" class="panel" style="margin:12px 0; background: var(--surface-alt, #f8fafc);">
                <div class="grid-3">
                  <div class="field"><label for="mc-name">Name</label><input id="mc-name" value="${escapeHtml(manualForm.name)}" placeholder="Recruiter name"></div>
                  <div class="field"><label for="mc-phone">Phone (10-digit / +91)</label><input id="mc-phone" value="${escapeHtml(manualForm.phone)}" placeholder="9876543210"></div>
                  <div class="field"><label for="mc-email">Email</label><input id="mc-email" type="email" value="${escapeHtml(manualForm.email)}" placeholder="hr@company.com"></div>
                  <div class="field"><label for="mc-role">Role</label><input id="mc-role" value="${escapeHtml(manualForm.role)}" placeholder="Python Developer"></div>
                  <div class="field"><label for="mc-company">Company</label><input id="mc-company" value="${escapeHtml(manualForm.company)}" placeholder="Acme"></div>
                  <div class="field"><label for="mc-city">City</label><input id="mc-city" value="${escapeHtml(manualForm.city)}" placeholder="Pune"></div>
                </div>
                <div class="card-actions">
                  <button type="submit" class="btn-primary btn-sm">Save Contact</button>
                  <button type="button" id="btn-cancel-manual" class="btn-ghost btn-sm">Cancel</button>
                </div>
              </form>`
            : ''
        }

        <div class="table-toolbar" style="flex-wrap:wrap; gap:10px;">
          <div class="segmented" role="group" aria-label="Filter contacts">
            <button type="button" data-cfilter="all" aria-pressed="${filterMode === 'all'}">All (${contacts.length})</button>
            <button type="button" data-cfilter="wa" aria-pressed="${filterMode === 'wa'}">WhatsApp Ready (${waReadyContacts.length})</button>
            <button type="button" data-cfilter="email" aria-pressed="${filterMode === 'email'}">Has Email (${contacts.filter((c) => c.email).length})</button>
            <button type="button" data-cfilter="followup" aria-pressed="${filterMode === 'followup'}">3d Follow-up (${followUpDueCount})</button>
            <button type="button" data-cfilter="replied" aria-pressed="${filterMode === 'replied'}">Replied</button>
          </div>
          <input type="search" id="outreach-search" value="${escapeHtml(searchQuery)}" placeholder="Search recruiter, role, phone, email...">
        </div>

        <div tabindex="0" role="region" aria-label="Recruiter contacts table" class="table-wrapper" style="max-block-size: 360px;">
          <table class="data-table">
            <thead>
              <tr>
                <th scope="col">Recruiter / Post</th>
                <th scope="col">City</th>
                <th scope="col">WhatsApp</th>
                <th scope="col">Email</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </section>
    `;

    // Session logins
    container.querySelector('#btn-li-login')?.addEventListener('click', () => {
      actions.startRun({ kind: 'linkedin-scan', mode: 'login' });
    });
    container.querySelector('#btn-wa-login')?.addEventListener('click', () => {
      actions.startRun({ kind: 'whatsapp', mode: 'login' });
    });

    // LinkedIn Scanner handlers
    container.querySelector('#li-roles')?.addEventListener('input', (e) => { scanRoles = e.target.value; });
    container.querySelector('#li-city')?.addEventListener('change', (e) => { scanCity = e.target.value; });
    container.querySelector('#li-focus')?.addEventListener('change', (e) => { scanFocus = e.target.value; });
    container.querySelector('#li-target')?.addEventListener('change', (e) => {
      scanTarget = Math.min(20, Math.max(1, Number(e.target.value) || 15));
    });
    container.querySelector('#li-skip')?.addEventListener('input', (e) => { scanSkipWords = e.target.value; });
    container.querySelector('#btn-stop-li-scan')?.addEventListener('click', () => {
      if (activeScanRun) actions.stopRun(activeScanRun.id);
    });
    container.querySelector('#li-scan-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await actions.startRun({
        kind: 'linkedin-scan',
        mode: 'scan',
        windowMode: state.windowMode,
        scanConfig: {
          roles: scanRoles,
          city: scanCity,
          focus: scanFocus,
          targetContacts: scanTarget,
          skipWords: scanSkipWords,
          keywordsOnly: true,
        },
      });
    });

    // WhatsApp Sender handlers
    container.querySelectorAll('[data-wa-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        waMode = b.dataset.waMode;
        render(false);
      });
    });
    container.querySelector('#wa-template')?.addEventListener('input', (e) => { waTemplate = e.target.value; });
    container.querySelector('#wa-cap')?.addEventListener('change', (e) => {
      waDailyLimit = Math.min(15, Math.max(1, Number(e.target.value) || 10));
      e.target.value = String(waDailyLimit);
    });
    container.querySelector('#wa-attach-resume')?.addEventListener('change', (e) => { waAttachResume = e.target.checked; });
    container.querySelector('#wa-use-ai')?.addEventListener('change', (e) => { waUseAi = e.target.checked; });
    container.querySelector('#btn-stop-wa')?.addEventListener('click', () => {
      if (activeWaRun) actions.stopRun(activeWaRun.id);
    });

    async function launchWhatsAppBatch(targetContacts, mode, isFollowUp = false) {
      if (!targetContacts.length) {
        actions.toast('No contacts with valid phone numbers in this selection.', true);
        return;
      }
      if (mode === 'live') {
        const remaining = Math.max(0, waDailyLimit - limits.waSentToday);
        if (remaining <= 0) {
          actions.toast(`Daily WhatsApp cap (${waDailyLimit}) already reached today.`, true);
          return;
        }
        const ok = await actions.confirm(
          'Confirm Live WhatsApp Auto-Send (Ban Risk Warning)',
          `Sending unsolicited automated WhatsApp messages to unsaved recruiters carries a real risk of WhatsApp restricting or banning your number.\n\nWe recommend using a secondary number or Draft & Review mode.\n\nProceed with up to ${Math.min(targetContacts.length, remaining)} message(s) at 60–120s intervals?`
        );
        if (!ok) return;
      }
      await actions.startRun({
        kind: 'whatsapp',
        mode,
        windowMode: mode === 'draft' ? 'show' : state.windowMode,
        outreachPayload: {
          contacts: targetContacts.slice(0, waDailyLimit),
          template: waTemplate,
          useAi: waUseAi,
          attachResume: waAttachResume,
          dailyLimit: waDailyLimit,
          isFollowUp,
        },
      });
    }

    container.querySelector('#btn-start-wa')?.addEventListener('click', () => {
      launchWhatsAppBatch(waReadyContacts, waMode, false);
    });

    // Bridge emails straight to Cold Email Studio
    container.querySelector('#btn-send-to-email-studio')?.addEventListener('click', () => {
      const items = emailReadyContacts.map((c) => ({
        recipient: c.email,
        company: c.company || '',
        jd: [c.role, c.snippet].filter(Boolean).join(' — ') || scanRoles || 'Software Developer',
      }));
      actions.queueColdEmails(items);
    });

    // Manual add + CSV import/export
    container.querySelector('#btn-toggle-manual')?.addEventListener('click', () => {
      manualOpen = !manualOpen;
      render(false);
    });
    container.querySelector('#btn-cancel-manual')?.addEventListener('click', () => {
      manualOpen = false;
      render(false);
    });
    container.querySelector('#manual-contact-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const payload = {
        name: form.querySelector('#mc-name').value.trim(),
        phone: form.querySelector('#mc-phone').value.trim(),
        email: form.querySelector('#mc-email').value.trim(),
        role: form.querySelector('#mc-role').value.trim(),
        company: form.querySelector('#mc-company').value.trim(),
        city: form.querySelector('#mc-city').value.trim(),
      };
      if (!payload.phone && !payload.email) {
        actions.toast('Enter at least a phone number or email.', true);
        return;
      }
      try {
        const res = await api.addOutreachContact(profile.id, payload);
        contacts = res.contacts || contacts;
        manualForm = { name: '', phone: '', email: '', role: '', company: '', city: '' };
        manualOpen = false;
        actions.toast(res.added ? 'Contact added.' : 'Contact merged with existing entry.');
        render(false);
      } catch (err) {
        actions.toast(err.message, true);
      }
    });

    container.querySelector('#outreach-csv-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const csvText = await file.text();
        const res = await api.importOutreachCsv(profile.id, csvText);
        contacts = res.contacts || contacts;
        actions.toast(`Imported ${res.added} new contact(s).`);
        render(false);
      } catch (err) {
        actions.toast(err.message, true);
      }
    });

    container.querySelector('#btn-export-contacts')?.addEventListener('click', async () => {
      try {
        const res = await fetch(`/api/profiles/${encodeURIComponent(profile.id)}/export/outreach-contacts`);
        if (!res.ok) throw new Error('Export failed');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${profile.id}-outreach-contacts.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        actions.toast('Could not export contacts CSV.', true);
      }
    });

    // Filters & row actions
    container.querySelectorAll('[data-cfilter]').forEach((b) => {
      b.addEventListener('click', () => {
        filterMode = b.dataset.cfilter;
        render(false);
      });
    });
    container.querySelector('#outreach-search')?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      render(false);
      const inp = container.querySelector('#outreach-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    });

    container.querySelectorAll('[data-wa-status]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        try {
          await api.updateOutreachContact(profile.id, sel.dataset.waStatus, { waStatus: sel.value });
          await render(true);
        } catch (err) {
          actions.toast(err.message, true);
        }
      });
    });

    container.querySelectorAll('[data-wa-single]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = contacts.find((x) => x.id === btn.dataset.waSingle);
        if (c) launchWhatsAppBatch([c], 'draft', Boolean(c.followUpDue));
      });
    });

    container.querySelectorAll('[data-del-contact]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.deleteOutreachContact(profile.id, btn.dataset.delContact);
          await render(true);
        } catch (err) {
          actions.toast(err.message, true);
        }
      });
    });
  }

  return { render };
}
