import { escapeHtml } from '../icons.js';

export function createEmailStudioController(ctx) {
  let queue = [];
  let sendMode = 'draft'; // 'draft' | 'live'
  let draftForm = { recipient: '', company: '', jd: '' };

  function hasDirectFormEntry() {
    return Boolean(draftForm.recipient.trim() || draftForm.jd.trim());
  }

  function render() {
    const { container, state, actions } = ctx;
    const profile = state.activeProfileDetail;
    if (!profile) return;

    const gmailSaved = Boolean(profile.sessions?.gmail);
    const hasGemini = Boolean(profile.secrets?.hasGeminiKey);
    const activeEmailRun = state.runs.find(
      (r) => r.profileId === profile.id && r.kind === 'cold-email' && r.status === 'running'
    );
    const canSubmitBatch = queue.length > 0 || hasDirectFormEntry();
    const targetCount = queue.length > 0 ? queue.length : 1;

    const queueRows = queue.length
      ? queue
          .map(
            (item, idx) => `
              <tr>
                <th scope="row">${escapeHtml(item.recipient)}</th>
                <td>${escapeHtml(item.company || '—')}</td>
                <td class="cell-truncate" title="${escapeHtml(item.jd)}">${escapeHtml(item.jd)}</td>
                <td>
                  <button type="button" class="btn-danger btn-sm" data-remove-q="${idx}">Remove</button>
                </td>
              </tr>
            `
          )
          .join('')
      : '<tr><td colspan="4" class="muted-note">Queue is empty. Fill the form on the left and click "Add to Queue" (or send directly).</td></tr>';

    container.innerHTML = `
      <header class="page-header">
        <div>
          <h1 class="page-title">Cold Email Studio</h1>
          <p class="page-desc">Crafts tailored emails via Gemini + attaches your resume in Gmail. Runs alongside Naukri/Wellfound/Indeed.</p>
        </div>
        <div class="header-actions">
          <span class="status-pill">
            ${state.browserMode === 'external' ? 'Mode: My Chrome (CDP)' : 'Mode: Internal Chrome'}
          </span>
          ${
            gmailSaved
              ? '<span class="status-pill is-ok"><span class="dot dot-ok"></span>Gmail Session Saved</span>'
              : '<span class="status-pill is-warn"><span class="dot dot-warn"></span>Gmail Login Needed</span>'
          }
          <span class="status-pill ${hasGemini ? 'is-ok' : ''}">
            ${hasGemini ? 'Gemini AI Enabled' : 'Template Fallback'}
          </span>
          <button type="button" id="btn-gmail-login" class="btn-secondary btn-sm">Login to Gmail</button>
        </div>
      </header>

      <div class="grid-2">
        <section class="panel">
          <h2 class="card-title">Recipient Details</h2>
          <p class="card-subtitle" style="margin-block-end: 12px;">
            Resume attached automatically: <code>${escapeHtml(profile.completeness?.resumeFilename || 'None')}</code>
          </p>

          <form id="email-add-form">
            <div class="field">
              <label for="ce-recipient">Recipient Email <span aria-hidden="true">*</span></label>
              <input type="email" id="ce-recipient" name="recipient" required value="${escapeHtml(draftForm.recipient)}" placeholder="recruiter@company.com" autocorrect="off" autocapitalize="none" spellcheck="false">
              <div class="error-msg">Enter a valid recipient email address.</div>
            </div>
            <div class="field">
              <label for="ce-company">Company Name (optional)</label>
              <input type="text" id="ce-company" name="company" value="${escapeHtml(draftForm.company)}" placeholder="e.g. Linear">
            </div>
            <div class="field">
              <label for="ce-jd">Role Title or Job Description <span aria-hidden="true">*</span></label>
              <textarea id="ce-jd" name="jd" required placeholder="e.g. Junior Python & GenAI Developer — FastAPI, LangChain, RAG">${escapeHtml(draftForm.jd)}</textarea>
              <div class="error-msg">Enter a target role or short job description.</div>
            </div>
            <button type="submit" class="btn-secondary">Add to Queue</button>
          </form>
        </section>

        <section class="panel">
          <div class="card-head">
            <div>
              <h2 class="card-title">Send Queue (${queue.length})</h2>
              <p class="card-subtitle">15–25s human pacing between emails; logs to <code>sent-emails.csv</code>.</p>
            </div>
            <div class="segmented" role="group" aria-label="Email delivery mode">
              <button type="button" data-email-mode="draft" aria-pressed="${sendMode === 'draft'}">Gmail Drafts</button>
              <button type="button" data-email-mode="live" aria-pressed="${sendMode === 'live'}">Send Live</button>
            </div>
          </div>

          <div tabindex="0" role="region" aria-label="Queued cold emails" class="table-wrapper" style="max-block-size: 260px;">
            <table class="data-table">
              <thead>
                <tr>
                  <th scope="col">Recipient</th>
                  <th scope="col">Company</th>
                  <th scope="col">Role / JD</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>${queueRows}</tbody>
            </table>
          </div>

          <div class="card-actions" style="justify-content: space-between; align-items: center;">
            <button type="button" id="btn-clear-queue" class="btn-ghost btn-sm" ${!queue.length ? 'disabled' : ''}>Clear Queue</button>
            ${
              activeEmailRun
                ? `<button type="button" id="btn-stop-email" class="btn-danger">Stop Running Batch</button>`
                : `<button type="button" id="btn-start-email" class="${sendMode === 'live' ? 'btn-primary' : 'btn-secondary'}" ${!canSubmitBatch ? 'disabled' : ''}>
                    ${sendMode === 'live' ? `Send ${targetCount} Live Email(s)` : `Save ${targetCount} Gmail Draft(s)`}
                   </button>`
            }
          </div>
        </section>
      </div>
    `;

    const addForm = container.querySelector('#email-add-form');
    const syncStartButton = () => {
      const btn = container.querySelector('#btn-start-email');
      if (!btn) return;
      const enabled = queue.length > 0 || hasDirectFormEntry();
      btn.disabled = !enabled;
      const count = queue.length > 0 ? queue.length : 1;
      btn.textContent = sendMode === 'live' ? `Send ${count} Live Email(s)` : `Save ${count} Gmail Draft(s)`;
    };

    addForm?.addEventListener('input', () => {
      draftForm.recipient = addForm.recipient.value;
      draftForm.company = addForm.company.value;
      draftForm.jd = addForm.jd.value;
      syncStartButton();
    });

    container.querySelector('#btn-gmail-login')?.addEventListener('click', () => {
      actions.startRun({ kind: 'cold-email', mode: 'login' });
    });

    container.querySelectorAll('[data-email-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        sendMode = b.dataset.emailMode;
        render();
      });
    });

    addForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!addForm.reportValidity()) return;
      queue.push({
        recipient: draftForm.recipient.trim(),
        company: draftForm.company.trim(),
        jd: draftForm.jd.trim(),
      });
      draftForm = { recipient: '', company: '', jd: '' };
      render();
    });

    container.querySelectorAll('[data-remove-q]').forEach((b) => {
      b.addEventListener('click', () => {
        queue.splice(Number(b.dataset.removeQ), 1);
        render();
      });
    });

    container.querySelector('#btn-clear-queue')?.addEventListener('click', () => {
      queue = [];
      render();
    });

    container.querySelector('#btn-stop-email')?.addEventListener('click', () => {
      if (activeEmailRun) actions.stopRun(activeEmailRun.id);
    });

    container.querySelector('#btn-start-email')?.addEventListener('click', async () => {
      let tasksToSend = [...queue];
      let usedDirectForm = false;
      if (tasksToSend.length === 0) {
        if (!addForm?.reportValidity()) return;
        tasksToSend = [
          {
            recipient: draftForm.recipient.trim(),
            company: draftForm.company.trim(),
            jd: draftForm.jd.trim(),
          },
        ];
        usedDirectForm = true;
      }

      if (sendMode === 'live') {
        const ok = await actions.confirm(
          `Send ${tasksToSend.length} live email(s)?`,
          `This will attach ${profile.completeness?.resumeFilename || 'your resume'} and send real emails from your Gmail session.`
        );
        if (!ok) return;
      }

      const started = await actions.startRun({
        kind: 'cold-email',
        mode: sendMode,
        windowMode: state.windowMode,
        tasks: tasksToSend,
      });
      if (started) {
        if (usedDirectForm) draftForm = { recipient: '', company: '', jd: '' };
        else queue = [];
        render();
      }
    });
  }

  function addQueuedItems(items = []) {
    const existing = new Set(queue.map((q) => String(q.recipient || '').toLowerCase()));
    let added = 0;
    for (const item of items) {
      const email = String(item.recipient || '').trim().toLowerCase();
      if (!email || existing.has(email)) continue;
      existing.add(email);
      queue.push({
        recipient: email,
        company: String(item.company || '').trim(),
        jd: String(item.jd || '').trim() || 'Software Developer',
      });
      added++;
    }
    return added;
  }

  return { render, addQueuedItems };
}
