import { api } from '../api.js';
import { escapeHtml } from '../icons.js';

export async function renderScheduler(ctx) {
  const { container, state, actions } = ctx;
  const profile = state.activeProfileDetail;
  if (!profile) return;

  container.innerHTML = '<div class="panel">Checking Windows Task Scheduler...</div>';

  let data;
  try {
    data = await api.getScheduler(profile.id);
  } catch (err) {
    container.innerHTML = `<div class="panel">Could not query Task Scheduler: ${escapeHtml(err.message)}</div>`;
    return;
  }

  if (!data.supported) {
    container.innerHTML = `
      <header class="page-header">
        <div>
          <h1 class="page-title">Background Schedules</h1>
          <p class="page-desc">${escapeHtml(data.reason || 'Unavailable on this OS.')}</p>
        </div>
      </header>
    `;
    return;
  }

  const rowsHtml = data.tasks
    .map((t) => {
      const stateText = t.state || 'NotRegistered';
      const pillClass =
        stateText === 'Running'
          ? 'is-running'
          : stateText === 'Ready'
          ? 'is-ok'
          : stateText === 'Disabled'
          ? 'is-warn'
          : '';
      const nextText = t.nextRunTime ? new Date(t.nextRunTime).toLocaleString() : '—';
      const lastText = t.lastRunTime ? new Date(t.lastRunTime).toLocaleString() : 'Never';

      const controls = !t.registered
        ? `<button type="button" class="btn-secondary btn-sm" data-sched-act="register-one" data-task-key="${escapeHtml(t.key)}">Register</button>`
        : `
          <button type="button" class="btn-secondary btn-sm" data-sched-act="run-now" data-task-key="${escapeHtml(t.key)}">Run Now</button>
          ${
            stateText === 'Disabled'
              ? `<button type="button" class="btn-primary btn-sm" data-sched-act="enable" data-task-key="${escapeHtml(t.key)}">Enable</button>`
              : `<button type="button" class="btn-warn btn-sm" data-sched-act="disable" data-task-key="${escapeHtml(t.key)}">Pause</button>`
          }
        `;

      return `
        <tr>
          <th scope="row">
            <div>${escapeHtml(t.title)}</div>
            <div class="muted-note"><code>${escapeHtml(t.taskName)}</code></div>
          </th>
          <td data-label="Cadence">${escapeHtml(t.cadence)}</td>
          <td data-label="State"><span class="status-pill ${pillClass}">${escapeHtml(stateText)}</span></td>
          <td data-label="Next Run" class="muted-note">${escapeHtml(nextText)}</td>
          <td data-label="Last Run" class="muted-note">${escapeHtml(lastText)}</td>
          <td data-label="Actions"><div style="display:flex; gap:6px; flex-wrap:wrap;">${controls}</div></td>
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <header class="page-header">
      <div>
        <h1 class="page-title">Background Schedules</h1>
        <p class="page-desc">
          Optional: Windows Task Scheduler jobs for <strong>${escapeHtml(profile.displayName)}</strong>.
          When registered, these run automatically on Windows startup/logon even when this app is closed.
          Leave them unregistered if you only want jobs to run when you click them here.
        </p>
      </div>
      <div class="header-actions">
        <button type="button" id="btn-sched-refresh" class="btn-secondary btn-sm">Refresh</button>
        <button type="button" id="btn-sched-register-all" class="btn-primary btn-sm">Register All Tasks</button>
        <button type="button" id="btn-sched-remove-all" class="btn-danger btn-sm">Remove All</button>
      </div>
    </header>

    <section class="panel">
      <div tabindex="0" role="region" aria-label="Windows Task Scheduler jobs" class="table-wrapper">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">Task</th>
              <th scope="col">Schedule</th>
              <th scope="col">State</th>
              <th scope="col">Next Run</th>
              <th scope="col">Last Run</th>
              <th scope="col">Controls</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </section>
  `;

  const execAction = async (payload, okMsg) => {
    container.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      await api.runSchedulerAction({ profileId: profile.id, ...payload });
      actions.toast(okMsg);
      await renderScheduler(ctx);
    } catch (err) {
      actions.toast(err.message, true);
      await renderScheduler(ctx);
    }
  };

  container.querySelector('#btn-sched-refresh')?.addEventListener('click', () => renderScheduler(ctx));
  container.querySelector('#btn-sched-register-all')?.addEventListener('click', async () => {
    const ok = await actions.confirm(
      `Enable automatic background startup for "${profile.displayName}"?`,
      'This registers Windows Task Scheduler jobs that launch Chrome automatically in the background whenever Windows starts/logs on. Cancel to keep manual-only mode.'
    );
    if (!ok) return;
    await execAction({ action: 'register' }, 'Registered all 3 scheduled tasks.');
  });
  container.querySelector('#btn-sched-remove-all')?.addEventListener('click', async () => {
    const ok = await actions.confirm(
      `Remove all scheduled tasks for "${profile.displayName}"?`,
      'Automatic hourly runs will stop until registered again.'
    );
    if (!ok) return;
    await execAction({ action: 'remove' }, 'Removed scheduled tasks.');
  });

  container.querySelectorAll('[data-sched-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.schedAct;
      const key = btn.dataset.taskKey;
      if (act === 'register-one') {
        const ok = await actions.confirm(
          `Enable automatic logon task "${key}"?`,
          'This will start the task automatically in the background whenever you log into Windows.'
        );
        if (!ok) return;
        return execAction({ action: 'register', keys: [key] }, `Registered ${key}`);
      }
      if (act === 'run-now') return execAction({ action: 'run-now', key }, `Triggered ${key}`);
      if (act === 'enable') return execAction({ action: 'enable', key }, `Enabled ${key}`);
      if (act === 'disable') return execAction({ action: 'disable', key }, `Paused ${key}`);
    });
  });
}
