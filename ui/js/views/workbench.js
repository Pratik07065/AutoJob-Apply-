import { api } from '../api.js';
import { escapeHtml } from '../icons.js';

const JOBS = [
  {
    kind: 'naukri-refresh',
    title: 'Naukri Profile Refresh',
    subtitle: 'Cycles headline trailing dots & re-uploads CV daily if outdated.',
    sessionKey: 'naukriRefresh',
    supportsDryLive: false,
    hasForceCv: true,
  },
  {
    kind: 'naukri',
    title: 'Naukri Auto-Apply',
    subtitle: 'Applies to matching dev & AI listings (cap: 20/day, 10/run).',
    sessionKey: 'naukriApply',
    supportsDryLive: true,
  },
  {
    kind: 'wellfound',
    title: 'Wellfound Auto-Apply',
    subtitle: 'Fills cover letters, Q&A & relocation prompts (cap: 50/day).',
    sessionKey: 'wellfound',
    supportsDryLive: true,
  },
  {
    kind: 'indeed',
    title: 'Indeed Auto-Apply',
    subtitle: 'Applies on Indeed & external company forms (cap: 50/day).',
    sessionKey: 'indeed',
    supportsDryLive: true,
  },
];

let workbenchRenderSeq = 0;

export async function renderWorkbench(ctx) {
  const mySeq = ++workbenchRenderSeq;
  const { container, state, actions } = ctx;
  const profile = state.activeProfileDetail;
  if (!profile) {
    container.innerHTML = '<div class="panel">Loading profile...</div>';
    return;
  }

  let stats = state.stats;
  let winState = { showingPaused: false };
  try {
    const tasks = [api.getStats(profile.id), api.getWindowsState()];
    if (state.browserMode === 'external') tasks.push(actions.probeCdp(state.cdpUrl));
    const [s, w] = await Promise.all(tasks);
    if (mySeq !== workbenchRenderSeq || state.view !== 'workbench') return;
    stats = s;
    state.stats = s;
    winState = w;
  } catch (e) {
    if (mySeq !== workbenchRenderSeq || state.view !== 'workbench') return;
  }

  const activeRunsForProfile = state.runs.filter(
    (r) => r.profileId === profile.id && r.status === 'running'
  );
  const recentRuns = state.runs.filter((r) => r.profileId === profile.id).slice(0, 6);

  const missing = profile.completeness?.missing || [];
  const bannerHtml = !profile.completeness?.ready
    ? `
      <div class="banner is-warn" role="status">
        <div>
          <strong>Profile setup incomplete:</strong>
          <span class="muted-note">Missing ${escapeHtml(missing.join(', '))}</span>
        </div>
        <button type="button" class="btn-secondary btn-sm" data-goto="profile-wizard">Complete Profile</button>
      </div>
    `
    : '';

  const metersHtml = ['naukri', 'wellfound', 'indeed']
    .map((site) => {
      const item = stats?.daily?.[site] || { count: 0, cap: site === 'naukri' ? 20 : 50 };
      const pct = Math.min(100, Math.round((item.count / Math.max(1, item.cap)) * 100));
      return `
        <div class="meter-card">
          <div class="meter-top">
            <span class="meter-label">${site.toUpperCase()} TODAY</span>
            <span class="meter-val">${item.count} / ${item.cap}</span>
          </div>
          <div class="meter-track"><div class="meter-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    })
    .join('');

  const cardsHtml = JOBS.map((job) => {
    const running = activeRunsForProfile.find((r) => r.kind === job.kind);
    const hasSession = Boolean(profile.sessions?.[job.sessionKey]);
    const sessionPill = hasSession
      ? '<span class="status-pill is-ok"><span class="dot dot-ok"></span>Session Saved</span>'
      : '<span class="status-pill is-warn"><span class="dot dot-warn"></span>Login Needed</span>';

    const actionButtons = running
      ? `<button type="button" class="btn-danger btn-sm" data-stop-run="${escapeHtml(running.id)}">Stop (${escapeHtml(running.label)})</button>
         <button type="button" class="btn-secondary btn-sm" data-inspect-run="${escapeHtml(running.id)}">View Logs</button>`
      : job.supportsDryLive
      ? `<button type="button" class="btn-secondary btn-sm" data-run-kind="${job.kind}" data-run-mode="login">Login</button>
         <button type="button" class="btn-secondary btn-sm" data-run-kind="${job.kind}" data-run-mode="dry">Dry Run</button>
         <button type="button" class="btn-primary btn-sm" data-run-kind="${job.kind}" data-run-mode="live">Go Live</button>`
      : `<button type="button" class="btn-secondary btn-sm" data-run-kind="${job.kind}" data-run-mode="login">Login</button>
         <button type="button" class="btn-primary btn-sm" data-run-kind="${job.kind}" data-run-mode="run">Run Refresh</button>`;

    return `
      <article class="panel">
        <div class="card-head">
          <div>
            <h2 class="card-title">${escapeHtml(job.title)}</h2>
            <p class="card-subtitle">${escapeHtml(job.subtitle)}</p>
          </div>
          ${running ? '<span class="status-pill is-running"><span class="dot dot-ok"></span>Running</span>' : sessionPill}
        </div>
        ${
          job.hasForceCv
            ? `<label class="checkbox-row">
                <input type="checkbox" id="chk-force-cv" ${state.forceCv ? 'checked' : ''}>
                <span>Force CV re-upload even if already uploaded today</span>
               </label>`
            : ''
        }
        <div class="card-actions">${actionButtons}</div>
      </article>
    `;
  }).join('');

  const runsRows = recentRuns.length
    ? recentRuns
        .map((r) => {
          const pillClass =
            r.status === 'running'
              ? 'is-running'
              : r.status === 'completed'
              ? 'is-ok'
              : r.status === 'stopped'
              ? 'is-warn'
              : 'is-danger';
          return `
            <tr>
              <th scope="row">${escapeHtml(r.label)}</th>
              <td><span class="status-pill ${pillClass}">${escapeHtml(r.status)}</span></td>
              <td class="muted-note">${new Date(r.startedAt).toLocaleTimeString()}</td>
              <td>
                <button type="button" class="btn-ghost btn-sm" data-inspect-run="${escapeHtml(r.id)}">Logs</button>
                ${
                  r.status === 'running'
                    ? `<button type="button" class="btn-danger btn-sm" data-stop-run="${escapeHtml(r.id)}">Stop</button>`
                    : ''
                }
              </td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="4" class="muted-note">No tasks started in this session yet.</td></tr>';

  const isExternal = state.browserMode === 'external';
  const cdpConnected = Boolean(state.cdpStatus?.connected);
  const modeStripHtml = isExternal
    ? `
      <div class="banner ${cdpConnected ? 'is-ok' : 'is-warn'}" role="status">
        <div>
          <strong>External Browser Mode (Watch Live):</strong>
          <span class="muted-note">
            ${
              cdpConnected
                ? `Attached target ${escapeHtml(state.cdpUrl)} (${state.cdpStatus.openTabsCount || 0} open tab(s)). Tasks open as new tabs in your Chrome.`
                : `Chrome not detected at ${escapeHtml(state.cdpUrl)}. Launch Debug Chrome or switch to Internal Browser.`
            }
          </span>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button type="button" id="btn-wb-check-cdp" class="btn-secondary btn-sm">Check</button>
          ${!cdpConnected ? '<button type="button" id="btn-wb-launch-cdp" class="btn-primary btn-sm">Launch Debug Chrome</button>' : ''}
          <button type="button" id="btn-switch-browser-mode" class="btn-secondary btn-sm">Switch Mode</button>
        </div>
      </div>
    `
    : '';

  container.innerHTML = `
    <header class="page-header">
      <div>
        <h1 class="page-title">Workbench</h1>
        <p class="page-desc">
          Profile: <strong>${escapeHtml(profile.displayName)}</strong>
          ${profile.completeness?.resumeFilename ? ` · Resume: <code>${escapeHtml(profile.completeness.resumeFilename)}</code>` : ''}
          · Browser: <strong>${isExternal ? 'External Chrome (CDP)' : 'Internal Isolated'}</strong>
        </p>
      </div>
      <div class="header-actions">
        <button type="button" id="btn-change-browser-mode" class="btn-secondary btn-sm">
          ${isExternal ? 'Mode: My Browser' : 'Mode: Internal'}
        </button>
        ${
          !isExternal
            ? `<div class="segmented" role="group" aria-label="Browser window visibility">
                <button type="button" data-winmode="hidden" aria-pressed="${state.windowMode === 'hidden'}">Hidden</button>
                <button type="button" data-winmode="minimize" aria-pressed="${state.windowMode === 'minimize'}">Minimized</button>
                <button type="button" data-winmode="show" aria-pressed="${state.windowMode === 'show'}">Show</button>
              </div>
              <button type="button" id="btn-win-toggle" class="btn-secondary btn-sm">
                ${winState.showingPaused ? 'Hide Browsers' : 'Show Running Browsers'}
              </button>`
            : ''
        }
        <button type="button" id="btn-quick-check" class="btn-secondary btn-sm">Quick Check</button>
        <button type="button" id="btn-full-check" class="btn-secondary btn-sm">Verify Sessions</button>
      </div>
    </header>

    ${modeStripHtml}
    ${bannerHtml}

    <section class="grid-3" aria-label="Daily application caps">
      ${metersHtml}
    </section>
    ${
      stats?.lastRefresh
        ? `<p class="muted-note" style="margin: 8px 0 16px;">Last refresh: <code>${escapeHtml(stats.lastRefresh)}</code></p>`
        : '<div style="height: 14px"></div>'
    }

    <section class="grid-2" aria-label="Automation tasks">
      ${cardsHtml}
    </section>

    <section class="panel" style="margin-block-start: 16px;">
      <div class="card-head">
        <div>
          <h2 class="card-title">Session Activity</h2>
          <p class="card-subtitle">Live and completed tasks triggered from this workbench.</p>
        </div>
      </div>
      <div tabindex="0" role="region" aria-label="Recent automation runs" class="table-wrapper" style="max-block-size: 240px;">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">Task</th>
              <th scope="col">Status</th>
              <th scope="col">Started</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>${runsRows}</tbody>
        </table>
      </div>
    </section>
  `;

  container.querySelector('[data-goto]')?.addEventListener('click', (e) => {
    actions.navigate(e.currentTarget.dataset.goto);
  });

  container.querySelector('#btn-change-browser-mode')?.addEventListener('click', () => {
    actions.openBrowserModeSelector();
  });
  container.querySelector('#btn-switch-browser-mode')?.addEventListener('click', () => {
    actions.openBrowserModeSelector();
  });
  container.querySelector('#btn-wb-check-cdp')?.addEventListener('click', async () => {
    await actions.probeCdp(state.cdpUrl);
    renderWorkbench(ctx);
  });
  container.querySelector('#btn-wb-launch-cdp')?.addEventListener('click', async () => {
    try {
      const res = await api.launchCdpBrowser(state.cdpUrl);
      actions.toast(res.connected ? 'Debug Chrome ready.' : 'Launching Chrome...');
      await actions.probeCdp(state.cdpUrl);
      renderWorkbench(ctx);
    } catch (err) {
      actions.toast(err.message, true);
    }
  });

  container.querySelectorAll('[data-winmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.windowMode = btn.dataset.winmode;
      container.querySelectorAll('[data-winmode]').forEach((other) => {
        other.setAttribute('aria-pressed', String(other === btn));
      });
    });
  });

  container.querySelector('#chk-force-cv')?.addEventListener('change', (e) => {
    state.forceCv = e.target.checked;
  });

  container.querySelector('#btn-win-toggle')?.addEventListener('click', async () => {
    const action = winState.showingPaused ? 'hide' : 'show';
    try {
      const res = await api.toggleWindows(profile.id, action);
      actions.toast(
        action === 'show'
          ? `Brought ${res.changed} browser window(s) into view.`
          : `Hid ${res.changed} browser window(s); auto-hiding resumed.`
      );
      renderWorkbench(ctx);
    } catch (err) {
      actions.toast(err.message, true);
    }
  });

  container.querySelector('#btn-quick-check')?.addEventListener('click', () => {
    actions.startRun({ kind: 'check-setup', mode: 'quick' });
  });

  container.querySelector('#btn-full-check')?.addEventListener('click', () => {
    actions.startRun({ kind: 'check-setup', mode: 'full' });
  });

  container.querySelectorAll('[data-run-kind]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const kind = btn.dataset.runKind;
      const mode = btn.dataset.runMode;
      if (mode === 'live') {
        const ok = await actions.confirm(
          `Start ${kind} in LIVE mode?`,
          `This will submit real applications under "${profile.displayName}" and log them to applications.csv.`
        );
        if (!ok) return;
      }
      await actions.startRun({
        kind,
        mode,
        windowMode: state.windowMode,
        forceCv: state.forceCv,
      });
    });
  });

  container.querySelectorAll('[data-stop-run]').forEach((btn) => {
    btn.addEventListener('click', () => actions.stopRun(btn.dataset.stopRun));
  });

  container.querySelectorAll('[data-inspect-run]').forEach((btn) => {
    btn.addEventListener('click', () => actions.selectConsoleRun(btn.dataset.inspectRun, true));
  });
}
