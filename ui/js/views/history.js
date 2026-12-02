import { api } from '../api.js';
import { escapeHtml } from '../icons.js';

export function createHistoryController(ctx) {
  let tab = 'applications'; // 'applications' | 'emails'
  let searchQuery = '';
  let siteFilter = 'all';
  let cachedProfileId = null;
  let historyData = null;

  async function render(forceRefresh = false) {
    const { container, state, actions } = ctx;
    const profile = state.activeProfileDetail;
    if (!profile) return;

    if (!historyData || cachedProfileId !== profile.id || forceRefresh) {
      try {
        historyData = await api.getHistory(profile.id);
        cachedProfileId = profile.id;
      } catch (err) {
        actions.toast(err.message, true);
        return;
      }
    }

    const activeDataset =
      tab === 'applications'
        ? historyData.applications
        : tab === 'emails'
        ? historyData.emails
        : historyData.whatsapp;
    const rows = (activeDataset?.rows || []).filter((r) => {
      if (tab === 'applications' && siteFilter !== 'all') {
        if ((r.Site || '').toLowerCase() !== siteFilter) return false;
      }
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return Object.values(r).some((val) => String(val || '').toLowerCase().includes(q));
    });

    const tableHtml =
      tab === 'applications'
        ? buildApplicationsTable(rows)
        : tab === 'emails'
        ? buildEmailsTable(rows)
        : buildWhatsappTable(rows);

    container.innerHTML = `
      <header class="page-header">
        <div>
          <h1 class="page-title">History & Audit Logs</h1>
          <p class="page-desc">Live view of <code>applications.csv</code>, <code>sent-emails.csv</code>, and <code>whatsapp-outreach.csv</code> for <strong>${escapeHtml(profile.displayName)}</strong>.</p>
        </div>
        <div class="header-actions">
          <div class="segmented" role="group" aria-label="History dataset">
            <button type="button" data-hist-tab="applications" aria-pressed="${tab === 'applications'}">
              Applications (${historyData.applications?.rows?.length || 0})
            </button>
            <button type="button" data-hist-tab="emails" aria-pressed="${tab === 'emails'}">
              Sent Emails (${historyData.emails?.rows?.length || 0})
            </button>
            <button type="button" data-hist-tab="whatsapp" aria-pressed="${tab === 'whatsapp'}">
              WhatsApp (${historyData.whatsapp?.rows?.length || 0})
            </button>
          </div>
          <button type="button" id="btn-refresh-history" class="btn-secondary btn-sm">Refresh</button>
          <button type="button" id="btn-export-csv" class="btn-secondary btn-sm">Export CSV</button>
        </div>
      </header>

      <section class="panel">
        <div class="table-toolbar">
          <search>
            <form id="history-filter-form">
              <label for="hist-search" class="visually-hidden">Search records</label>
              <input type="search" id="hist-search" value="${escapeHtml(searchQuery)}" placeholder="Search role, company, email, skills...">
              ${
                tab === 'applications'
                  ? `<select id="hist-site" aria-label="Filter by site">
                      <option value="all" ${siteFilter === 'all' ? 'selected' : ''}>All sites</option>
                      <option value="naukri" ${siteFilter === 'naukri' ? 'selected' : ''}>Naukri</option>
                      <option value="wellfound" ${siteFilter === 'wellfound' ? 'selected' : ''}>Wellfound</option>
                      <option value="indeed" ${siteFilter === 'indeed' ? 'selected' : ''}>Indeed</option>
                    </select>`
                  : ''
              }
            </form>
          </search>
          <span class="muted-note">Showing ${rows.length} row(s)</span>
        </div>

        <div tabindex="0" role="region" aria-labelledby="hist-caption" class="table-wrapper">
          ${tableHtml}
        </div>
      </section>
    `;

    container.querySelectorAll('[data-hist-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        tab = b.dataset.histTab;
        render(false);
      });
    });

    container.querySelector('#btn-refresh-history')?.addEventListener('click', () => render(true));
    container.querySelector('#btn-export-csv')?.addEventListener('click', async () => {
      try {
        const res = await fetch(`/api/profiles/${encodeURIComponent(profile.id)}/export/${tab}`);
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          actions.toast(data.error || 'Nothing to export yet.', true);
          return;
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${profile.id}-${
          tab === 'emails' ? 'sent-emails.csv' : tab === 'whatsapp' ? 'whatsapp-outreach.csv' : 'applications.csv'
        }`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        actions.toast('Could not export CSV right now.', true);
      }
    });
    container.querySelector('#history-filter-form')?.addEventListener('submit', (e) => e.preventDefault());

    container.querySelector('#hist-search')?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      render(false);
      const inp = container.querySelector('#hist-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    });

    container.querySelector('#hist-site')?.addEventListener('change', (e) => {
      siteFilter = e.target.value;
      render(false);
    });

    container.querySelectorAll('[data-view-jd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.viewJd);
        const row = rows[idx];
        if (!row) return;
        actions.showDetail(
          `${row.Role || row.Subject || 'Record Details'}`,
          Object.entries(row)
            .map(([k, v]) => `${k}:\n${v || '—'}`)
            .join('\n\n')
        );
      });
    });
  }

  function buildApplicationsTable(rows) {
    const body = rows.length
      ? rows
          .map((r, idx) => {
            const link = r['Job Link']
              ? `<a href="${escapeHtml(r['Job Link'])}" target="_blank" rel="noopener noreferrer">Open</a>`
              : '—';
            const ver = (r.Verified || 'n/a').toLowerCase();
            const verClass = ver === 'verified' ? 'is-ok' : ver === 'missing' ? 'is-danger' : '';
            return `
              <tr>
                <th scope="row" class="cell-truncate" title="${escapeHtml(r.Role)}">${escapeHtml(r.Role || '—')}</th>
                <td data-label="Company">${escapeHtml(r.Company || '—')}</td>
                <td data-label="Site">${escapeHtml(r.Site || '—')}</td>
                <td data-label="Verified"><span class="status-pill ${verClass}">${escapeHtml(r.Verified || 'n/a')}</span></td>
                <td data-label="Date" class="muted-note">${escapeHtml(r.Date || '')}</td>
                <td data-label="Link">${link}</td>
                <td data-label="Details">
                  <button type="button" class="btn-ghost btn-sm" data-view-jd="${idx}">Inspect</button>
                </td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="7" class="muted-note">No application rows recorded yet.</td></tr>';

    return `
      <table class="data-table">
        <caption id="hist-caption" class="visually-hidden">Job applications log</caption>
        <thead>
          <tr>
            <th scope="col">Role</th>
            <th scope="col">Company</th>
            <th scope="col">Site</th>
            <th scope="col">Verified</th>
            <th scope="col">Date</th>
            <th scope="col">Link</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    `;
  }

  function buildEmailsTable(rows) {
    const body = rows.length
      ? rows
          .map((r, idx) => {
            const status = (r.Status || '').toLowerCase();
            const pillClass = status.includes('sent') ? 'is-ok' : status.includes('draft') ? 'is-warn' : 'is-danger';
            return `
              <tr>
                <th scope="row">${escapeHtml(r.Recipient || '—')}</th>
                <td data-label="Company">${escapeHtml(r.Company || '—')}</td>
                <td data-label="Subject" class="cell-truncate" title="${escapeHtml(r.Subject)}">${escapeHtml(r.Subject || '—')}</td>
                <td data-label="Status"><span class="status-pill ${pillClass}">${escapeHtml(r.Status || '—')}</span></td>
                <td data-label="Resume">${escapeHtml(r['Resume Attached'] || '—')}</td>
                <td data-label="Date" class="muted-note">${escapeHtml(r.Date || '')}</td>
                <td data-label="Details">
                  <button type="button" class="btn-ghost btn-sm" data-view-jd="${idx}">Inspect</button>
                </td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="7" class="muted-note">No cold email records yet.</td></tr>';

    return `
      <table class="data-table">
        <caption id="hist-caption" class="visually-hidden">Sent cold emails log</caption>
        <thead>
          <tr>
            <th scope="col">Recipient</th>
            <th scope="col">Company</th>
            <th scope="col">Subject</th>
            <th scope="col">Status</th>
            <th scope="col">Resume</th>
            <th scope="col">Date</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    `;
  }

  function buildWhatsappTable(rows) {
    const body = rows.length
      ? rows
          .map((r, idx) => {
            const status = (r.Status || '').toLowerCase();
            const pillClass = status.includes('sent') ? 'is-ok' : status.includes('draft') ? 'is-warn' : 'is-danger';
            return `
              <tr>
                <th scope="row">${escapeHtml(r.Recruiter || '—')}</th>
                <td data-label="Phone"><code>${escapeHtml(r.Phone || '—')}</code></td>
                <td data-label="Role">${escapeHtml([r.Role, r.Company].filter(Boolean).join(' · ') || '—')}</td>
                <td data-label="Mode">${escapeHtml(r.Mode || '—')}</td>
                <td data-label="Status"><span class="status-pill ${pillClass}">${escapeHtml(r.Status || '—')}</span></td>
                <td data-label="Resume">${escapeHtml(r['Resume Attached'] || '—')}</td>
                <td data-label="Details">
                  <button type="button" class="btn-ghost btn-sm" data-view-jd="${idx}">Inspect</button>
                </td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="7" class="muted-note">No WhatsApp outreach records yet.</td></tr>';

    return `
      <table class="data-table">
        <caption id="hist-caption" class="visually-hidden">WhatsApp outreach log</caption>
        <thead>
          <tr>
            <th scope="col">Recruiter</th>
            <th scope="col">Phone</th>
            <th scope="col">Role / Company</th>
            <th scope="col">Mode</th>
            <th scope="col">Status</th>
            <th scope="col">Resume</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    `;
  }

  return { render };
}
