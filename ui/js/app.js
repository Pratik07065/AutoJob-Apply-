import { api, subscribeRunStream, isRemoteHosted, getApiConfig, setApiConfig } from './api.js';
import { hydrateIcons, escapeHtml } from './icons.js';
import { renderWorkbench } from './views/workbench.js';
import { createWizardController } from './views/profile-wizard.js';
import { createEmailStudioController } from './views/email-studio.js';
import { createOutreachController } from './views/outreach.js';
import { createHistoryController } from './views/history.js';
import { renderScheduler } from './views/scheduler.js';

const state = {
  view: 'workbench',
  profiles: [],
  activeProfileId: 'default',
  activeProfileDetail: null,
  stats: null,
  runs: [],
  selectedConsoleRunId: null,
  consoleOpen: true,
  windowMode: 'hidden',
  browserMode: 'internal', // 'internal' | 'external'
  cdpUrl: 'http://127.0.0.1:9222',
  rememberStartupChoice: false,
  cdpStatus: null,
  forceCv: false,
};

const els = {
  main: document.getElementById('main-content'),
  profileSelect: document.getElementById('active-profile-select'),
  readyBadge: document.getElementById('profile-ready-badge'),
  sseDot: document.getElementById('sse-indicator'),
  sseLabel: document.getElementById('sse-label'),
  activeRunsPill: document.getElementById('active-runs-pill'),
  consoleBody: document.getElementById('console-body'),
  consoleOutput: document.getElementById('console-output'),
  consoleSelect: document.getElementById('console-run-select'),
  consoleBadge: document.getElementById('console-run-badge'),
  btnToggleConsole: document.getElementById('btn-toggle-console'),
  btnStopSelected: document.getElementById('btn-stop-selected-run'),
  confirmDialog: document.getElementById('confirm-dialog'),
  detailDialog: document.getElementById('detail-dialog'),
  startupDialog: document.getElementById('startup-mode-dialog'),
  backendDialog: document.getElementById('backend-connect-dialog'),
  toastRegion: document.getElementById('toast-region'),
};

function toast(msg, isError = false) {
  const div = document.createElement('div');
  div.className = `toast ${isError ? 'is-error' : ''}`;
  div.textContent = msg;
  els.toastRegion.appendChild(div);
  setTimeout(() => div.remove(), 4200);
}

function confirm(title, message) {
  return new Promise((resolve) => {
    document.getElementById('confirm-dialog-title').textContent = title;
    document.getElementById('confirm-dialog-message').textContent = message;
    els.confirmDialog.returnValue = '';
    const onClose = () => {
      const val = els.confirmDialog.returnValue;
      els.confirmDialog.returnValue = '';
      resolve(val === 'confirm');
    };
    els.confirmDialog.addEventListener('close', onClose, { once: true });
    els.confirmDialog.showModal();
  });
}

function showDetail(title, text) {
  document.getElementById('detail-dialog-title').textContent = title;
  document.getElementById('detail-dialog-body').textContent = text;
  els.detailDialog.returnValue = '';
  els.detailDialog.showModal();
}

const ctx = {
  container: els.main,
  state,
  actions: {
    toast,
    confirm,
    showDetail,
    navigate,
    reloadProfiles,
    startRun,
    stopRun,
    selectConsoleRun,
    openBrowserModeSelector,
    probeCdp,
    queueColdEmails: (items) => {
      const added = emailCtrl.addQueuedItems(items);
      navigate('email-studio');
      toast(added ? `Added ${added} recruiter email(s) to Cold Email Studio.` : 'All selected emails are already queued.');
    },
  },
};

const wizardCtrl = createWizardController(ctx);
const emailCtrl = createEmailStudioController(ctx);
const outreachCtrl = createOutreachController(ctx);
const historyCtrl = createHistoryController(ctx);

async function reloadProfiles(targetId = null) {
  const data = await api.getProfiles();
  state.profiles = data.profiles;
  state.activeProfileId = targetId || data.activeId || 'default';
  if (targetId && targetId !== data.activeId) {
    await api.setActiveProfile(targetId);
  }
  const detailRes = await api.getProfile(state.activeProfileId);
  state.activeProfileDetail = detailRes.profile;
  renderSidebarProfile();
}

function renderSidebarProfile() {
  els.profileSelect.innerHTML = state.profiles
    .map(
      (p) =>
        `<option value="${escapeHtml(p.id)}" ${p.id === state.activeProfileId ? 'selected' : ''}>${escapeHtml(p.displayName)}</option>`
    )
    .join('');

  const ready = state.activeProfileDetail?.completeness?.ready;
  els.readyBadge.className = `status-pill ${ready ? 'is-ok' : 'is-warn'}`;
  els.readyBadge.textContent = ready ? 'Profile Ready' : 'Needs Setup';
}

function renderConsole() {
  const runningCount = state.runs.filter((r) => r.status === 'running').length;
  els.consoleBadge.textContent = String(runningCount);
  els.activeRunsPill.textContent = `${runningCount} active task${runningCount === 1 ? '' : 's'}`;

  if (!state.selectedConsoleRunId && state.runs.length) {
    state.selectedConsoleRunId = state.runs[0].id;
  }

  const prevVal = state.selectedConsoleRunId;
  els.consoleSelect.innerHTML = state.runs.length
    ? state.runs
        .map(
          (r) =>
            `<option value="${escapeHtml(r.id)}" ${r.id === prevVal ? 'selected' : ''}>${escapeHtml(r.profileName)} · ${escapeHtml(r.label)} (${escapeHtml(r.status)})</option>`
        )
        .join('')
    : '<option value="">No tasks yet</option>';

  const activeRun = state.runs.find((r) => r.id === state.selectedConsoleRunId);
  if (activeRun) {
    els.consoleOutput.textContent = activeRun.logs?.length
      ? activeRun.logs.map((l) => l.text).join('\n')
      : `[${activeRun.label}] Running (waiting for output)...`;
    els.btnStopSelected.hidden = activeRun.status !== 'running';
    els.consoleBody.scrollTop = els.consoleBody.scrollHeight;
  } else {
    els.consoleOutput.textContent = 'Waiting for task output...';
    els.btnStopSelected.hidden = true;
  }
}

function selectConsoleRun(runId, openDrawer = false) {
  state.selectedConsoleRunId = runId;
  if (openDrawer) {
    state.consoleOpen = true;
    els.consoleBody.hidden = false;
    els.btnToggleConsole.setAttribute('aria-expanded', 'true');
  }
  renderConsole();
}

async function startRun(payload) {
  try {
    const res = await api.startRun({
      profileId: state.activeProfileId,
      browserMode: state.browserMode,
      cdpUrl: state.cdpUrl,
      ...payload,
    });
    selectConsoleRun(res.run.id, true);
    toast(`Started: ${res.run.label}`);
    return res.run;
  } catch (err) {
    if (err.code === 'PROFILE_LOCKED_EXTERNAL') {
      const ok = await confirm(
        'Profile In Use by Background Chrome',
        `${err.message}\n\nStop that background Chrome process and start this task now?`
      );
      if (ok) {
        try {
          await api.unlockProfile(state.activeProfileId, payload.kind);
          const retryRes = await api.startRun({
            profileId: state.activeProfileId,
            browserMode: state.browserMode,
            cdpUrl: state.cdpUrl,
            ...payload,
          });
          selectConsoleRun(retryRes.run.id, true);
          toast(`Unlocked & started: ${retryRes.run.label}`);
          return retryRes.run;
        } catch (retryErr) {
          toast(retryErr.message, true);
          return null;
        }
      }
      return null;
    }
    toast(err.message, true);
    return null;
  }
}

async function probeCdp(url = state.cdpUrl) {
  try {
    const status = await api.getCdpStatus(url);
    state.cdpStatus = status;
    return status;
  } catch (err) {
    const fallback = { connected: false, cdpUrl: url, reason: err.message };
    state.cdpStatus = fallback;
    return fallback;
  }
}

function openBrowserModeSelector() {
  const dlg = els.startupDialog;
  if (!dlg) return;

  let draftMode = state.browserMode;
  let draftWinMode = state.windowMode;
  const cdpInput = document.getElementById('startup-cdp-url');
  const statusPill = document.getElementById('startup-cdp-status');
  const rememberChk = document.getElementById('startup-remember-choice');
  cdpInput.value = state.cdpUrl || 'http://127.0.0.1:9222';
  rememberChk.checked = Boolean(state.rememberStartupChoice);

  const syncUi = () => {
    dlg.querySelectorAll('.mode-choice-card').forEach((card) => {
      const m = card.dataset.choiceMode;
      const active = m === draftMode;
      card.classList.toggle('is-selected', active);
      const radio = card.querySelector('input[type="radio"]');
      if (radio) radio.checked = active;
    });
    dlg.querySelectorAll('[data-startup-winmode]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.startupWinmode === draftWinMode));
    });
  };

  const refreshProbe = async () => {
    statusPill.className = 'status-pill';
    statusPill.textContent = 'Checking...';
    const st = await probeCdp(cdpInput.value.trim());
    if (st.connected) {
      statusPill.className = 'status-pill is-ok';
      statusPill.textContent = `Connected (${st.openTabsCount} tab${st.openTabsCount === 1 ? '' : 's'})`;
    } else {
      statusPill.className = 'status-pill is-warn';
      statusPill.textContent = 'Not detected';
    }
    return st;
  };

  syncUi();
  refreshProbe();

  const onCardClick = (e) => {
    if (e.target.closest('button, input[type="url"], label')) {
      const card = e.target.closest('.mode-choice-card');
      if (card) {
        draftMode = card.dataset.choiceMode;
        syncUi();
      }
      return;
    }
    const card = e.currentTarget;
    draftMode = card.dataset.choiceMode;
    syncUi();
  };

  const cards = dlg.querySelectorAll('.mode-choice-card');
  cards.forEach((c) => c.addEventListener('click', onCardClick));

  const winBtns = dlg.querySelectorAll('[data-startup-winmode]');
  const onWinClick = (e) => {
    e.stopPropagation();
    draftMode = 'internal';
    draftWinMode = e.currentTarget.dataset.startupWinmode;
    syncUi();
  };
  winBtns.forEach((b) => b.addEventListener('click', onWinClick));

  const probeBtn = document.getElementById('btn-startup-probe-cdp');
  const launchBtn = document.getElementById('btn-startup-launch-cdp');
  const continueBtn = document.getElementById('btn-startup-continue');

  const onProbe = () => refreshProbe();
  const onLaunch = async () => {
    launchBtn.disabled = true;
    launchBtn.textContent = 'Launching...';
    try {
      const res = await api.launchCdpBrowser(cdpInput.value.trim());
      if (res.connected) {
        draftMode = 'external';
        syncUi();
        await refreshProbe();
        toast(res.alreadyRunning ? 'External Chrome already connected.' : 'Debug Chrome launched & connected.');
      } else {
        toast(res.reason || 'Chrome launched, click Check in a moment.', true);
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      launchBtn.disabled = false;
      launchBtn.textContent = 'Launch Debug Chrome';
    }
  };

  const onContinue = async () => {
    const cleanUrl = cdpInput.value.trim() || 'http://127.0.0.1:9222';
    if (draftMode === 'external') {
      const st = await refreshProbe();
      if (!st.connected) {
        toast('External Chrome is not listening yet. Click "Launch Debug Chrome" or switch to Internal Browser.', true);
        return;
      }
    }
    try {
      const saved = await api.saveSettings({
        browserMode: draftMode,
        cdpUrl: cleanUrl,
        windowMode: draftWinMode,
        rememberStartupChoice: rememberChk.checked,
      });
      state.browserMode = saved.settings.browserMode;
      state.cdpUrl = saved.settings.cdpUrl;
      state.windowMode = saved.settings.windowMode;
      state.rememberStartupChoice = saved.settings.rememberStartupChoice;
      sessionStorage.setItem('aaStartupChosen', '1');
      dlg.returnValue = 'chosen';
      dlg.close();
      renderCurrentView();
    } catch (err) {
      toast(err.message, true);
    }
  };

  probeBtn.addEventListener('click', onProbe);
  launchBtn.addEventListener('click', onLaunch);
  continueBtn.addEventListener('click', onContinue);

  dlg.addEventListener(
    'close',
    () => {
      dlg.returnValue = '';
      cards.forEach((c) => c.removeEventListener('click', onCardClick));
      winBtns.forEach((b) => b.removeEventListener('click', onWinClick));
      probeBtn.removeEventListener('click', onProbe);
      launchBtn.removeEventListener('click', onLaunch);
      continueBtn.removeEventListener('click', onContinue);
    },
    { once: true }
  );

  dlg.returnValue = '';
  dlg.showModal();
}

async function stopRun(runId) {
  try {
    await api.stopRun(runId);
    toast('Stop signal sent.');
  } catch (err) {
    toast(err.message, true);
  }
}

async function renderCurrentView() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    const active = btn.dataset.view === state.view;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  switch (state.view) {
    case 'workbench':
      await renderWorkbench(ctx);
      break;
    case 'profile-wizard':
      wizardCtrl.render();
      break;
    case 'email-studio':
      emailCtrl.render();
      break;
    case 'outreach':
      await outreachCtrl.render(false);
      break;
    case 'history':
      await historyCtrl.render(false);
      break;
    case 'scheduler':
      await renderScheduler(ctx);
      break;
  }
}

function navigate(viewName) {
  state.view = viewName;
  renderCurrentView();
}

async function init() {
  hydrateIcons(document);

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.view));
  });

  els.profileSelect.addEventListener('change', async (e) => {
    try {
      await reloadProfiles(e.target.value);
      wizardCtrl.resetForProfileSwitch();
      await renderCurrentView();
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('btn-new-profile').addEventListener('click', () => {
    state.view = 'profile-wizard';
    document.querySelectorAll('.nav-item').forEach((btn) => {
      const active = btn.dataset.view === 'profile-wizard';
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    wizardCtrl.startNewProfile();
  });

  els.btnToggleConsole.addEventListener('click', () => {
    state.consoleOpen = !state.consoleOpen;
    els.consoleBody.hidden = !state.consoleOpen;
    els.btnToggleConsole.setAttribute('aria-expanded', String(state.consoleOpen));
  });

  els.consoleSelect.addEventListener('change', (e) => {
    state.selectedConsoleRunId = e.target.value;
    renderConsole();
  });

  els.btnStopSelected.addEventListener('click', () => {
    if (state.selectedConsoleRunId) stopRun(state.selectedConsoleRunId);
  });

  document.getElementById('btn-clear-console').addEventListener('click', () => {
    const run = state.runs.find((r) => r.id === state.selectedConsoleRunId);
    if (run) run.logs = [];
    renderConsole();
  });

  let activeStream = null;
  const connectStream = () => {
    if (activeStream) activeStream.close();
    activeStream = subscribeRunStream({
      onState(status) {
        if (status === 'connected') {
          els.sseDot.className = 'dot dot-ok';
          els.sseLabel.textContent = 'Server Connected';
        } else {
          els.sseDot.className = 'dot dot-warn';
          els.sseLabel.textContent = 'Reconnecting...';
        }
      },
      onSnapshot(data) {
        state.runs = data.runs || [];
        renderConsole();
        if (state.view === 'workbench' || state.view === 'email-studio' || state.view === 'outreach') renderCurrentView();
      },
      onStarted(run) {
        state.runs = [{ ...run, logs: [] }, ...state.runs.filter((r) => r.id !== run.id)];
        state.selectedConsoleRunId = run.id;
        renderConsole();
        if (state.view === 'workbench' || state.view === 'email-studio' || state.view === 'outreach') renderCurrentView();
      },
      onLog({ runId, entry }) {
        const target = state.runs.find((r) => r.id === runId);
        if (!target) return;
        target.logs = target.logs || [];
        target.logs.push(entry);
        if (target.logs.length > 500) target.logs.shift();
        if (state.selectedConsoleRunId === runId) {
          els.consoleOutput.textContent = target.logs.map((l) => l.text).join('\n');
          els.consoleBody.scrollTop = els.consoleBody.scrollHeight;
        }
      },
      async onEnded(run) {
        const idx = state.runs.findIndex((r) => r.id === run.id);
        if (idx >= 0) {
          state.runs[idx] = { ...state.runs[idx], ...run };
        }
        renderConsole();
        await reloadProfiles(state.activeProfileId).catch(() => {});
        if (state.view === 'workbench' || state.view === 'email-studio') renderCurrentView();
        if (state.view === 'outreach') await outreachCtrl.render(true);
        if (state.view === 'history') historyCtrl.render(true);
      },
    });
  };

  const loadWorkspace = async () => {
    const [_, settingsRes] = await Promise.all([reloadProfiles(), api.getSettings()]);
    if (settingsRes?.settings) {
      state.browserMode = settingsRes.settings.browserMode || 'internal';
      state.cdpUrl = settingsRes.settings.cdpUrl || 'http://127.0.0.1:9222';
      state.windowMode = settingsRes.settings.windowMode || 'hidden';
      state.rememberStartupChoice = Boolean(settingsRes.settings.rememberStartupChoice);
    }
    if (state.browserMode === 'external') {
      await probeCdp(state.cdpUrl);
    }
    await renderCurrentView();
    if (!state.rememberStartupChoice && !sessionStorage.getItem('aaStartupChosen')) {
      openBrowserModeSelector();
    }
  };

  const openBackendConnectDialog = () => {
    const dlg = els.backendDialog;
    if (!dlg) return;
    const cfg = getApiConfig();
    const urlInput = document.getElementById('bc-url');
    const tokenInput = document.getElementById('bc-token');
    const statusPill = document.getElementById('bc-status');
    const testBtn = document.getElementById('btn-bc-test');
    const form = document.getElementById('backend-connect-form');
    urlInput.value = cfg.baseUrl || (isRemoteHosted() ? '' : window.location.origin);
    tokenInput.value = cfg.token || '';
    statusPill.className = 'status-pill';
    statusPill.textContent = 'Not tested';

    const onTest = async () => {
      statusPill.className = 'status-pill';
      statusPill.textContent = 'Testing...';
      try {
        await api.testBackendConnection(urlInput.value, tokenInput.value);
        statusPill.className = 'status-pill is-ok';
        statusPill.textContent = 'Connected';
      } catch (err) {
        statusPill.className = 'status-pill is-danger';
        statusPill.textContent = err.message;
      }
    };

    const onSubmit = async (e) => {
      e.preventDefault();
      setApiConfig({ baseUrl: urlInput.value, token: tokenInput.value });
      try {
        await loadWorkspace();
        connectStream();
        dlg.close();
        toast('Backend connected.');
      } catch (err) {
        statusPill.className = 'status-pill is-danger';
        statusPill.textContent = err.message;
      }
    };

    testBtn.addEventListener('click', onTest);
    form.addEventListener('submit', onSubmit);
    dlg.addEventListener(
      'close',
      () => {
        testBtn.removeEventListener('click', onTest);
        form.removeEventListener('submit', onSubmit);
      },
      { once: true }
    );
    dlg.showModal();
  };

  document.getElementById('btn-backend-settings')?.addEventListener('click', openBackendConnectDialog);

  try {
    if (isRemoteHosted() && !getApiConfig().baseUrl) {
      els.main.innerHTML =
        '<div class="panel"><h2 class="card-title">Remote Mode (Netlify)</h2><p class="muted-note">Connect your running Auto-Apply backend server to load profiles and start automation.</p></div>';
      openBackendConnectDialog();
    } else {
      await loadWorkspace();
      connectStream();
    }
  } catch (err) {
    els.main.innerHTML = `<div class="panel">Failed to load workbench: ${escapeHtml(err.message)}</div>`;
    if (err.authRequired || isRemoteHosted()) openBackendConnectDialog();
  }

  window.addEventListener('pagehide', () => activeStream?.close());
  window.addEventListener('beforeunload', () => activeStream?.close());
}

init();
