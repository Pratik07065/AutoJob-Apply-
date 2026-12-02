async function request(url, options = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
  } catch (networkErr) {
    throw new Error(
      'Cannot reach local server (http://127.0.0.1:4310). Keep the terminal or start-ui.bat running and try again.'
    );
  }
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch (e) {
    data = { error: text };
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.code || null;
    err.lockDir = data.lockDir || null;
    err.validationErrors = data.validationErrors || null;
    throw err;
  }
  return data;
}

export const api = {
  getProfiles: () => request('/api/profiles'),
  setActiveProfile: (profileId) =>
    request('/api/profiles/active', { method: 'POST', body: JSON.stringify({ profileId }) }),
  getProfile: (id) => request(`/api/profiles/${encodeURIComponent(id)}`),
  createProfile: (payload) =>
    request('/api/profiles', { method: 'POST', body: JSON.stringify(payload) }),
  updateProfile: (id, payload) =>
    request(`/api/profiles/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteProfile: (id) =>
    request(`/api/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  uploadResume: (id, payload) =>
    request(`/api/profiles/${encodeURIComponent(id)}/resume`, { method: 'POST', body: JSON.stringify(payload) }),
  previewEnv: (payload) =>
    request('/api/profiles/preview-env', { method: 'POST', body: JSON.stringify(payload) }),
  getStats: (id) => request(`/api/profiles/${encodeURIComponent(id)}/stats`),
  getHistory: (id) => request(`/api/profiles/${encodeURIComponent(id)}/history`),
  getOutreachContacts: (id) => request(`/api/profiles/${encodeURIComponent(id)}/outreach/contacts`),
  addOutreachContact: (id, payload) =>
    request(`/api/profiles/${encodeURIComponent(id)}/outreach/contacts`, { method: 'POST', body: JSON.stringify(payload) }),
  importOutreachCsv: (id, csvText) =>
    request(`/api/profiles/${encodeURIComponent(id)}/outreach/contacts/import`, { method: 'POST', body: JSON.stringify({ csvText }) }),
  updateOutreachContact: (id, contactId, patch) =>
    request(`/api/profiles/${encodeURIComponent(id)}/outreach/contacts/${encodeURIComponent(contactId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteOutreachContact: (id, contactId) =>
    request(`/api/profiles/${encodeURIComponent(id)}/outreach/contacts/${encodeURIComponent(contactId)}`, { method: 'DELETE' }),
  getRuns: () => request('/api/runs'),
  startRun: (payload) =>
    request('/api/runs/start', { method: 'POST', body: JSON.stringify(payload) }),
  stopRun: (runId) =>
    request(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST', body: '{}' }),
  getWindowsState: () => request('/api/windows'),
  toggleWindows: (profileId, action) =>
    request('/api/windows', { method: 'POST', body: JSON.stringify({ profileId, action }) }),
  getScheduler: (profileId) =>
    request(`/api/scheduler?profileId=${encodeURIComponent(profileId)}`),
  runSchedulerAction: (payload) =>
    request('/api/scheduler', { method: 'POST', body: JSON.stringify(payload) }),
  getSettings: () => request('/api/settings'),
  saveSettings: (payload) =>
    request('/api/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  getCdpStatus: (url) =>
    request(`/api/browser/cdp-status?url=${encodeURIComponent(url || 'http://127.0.0.1:9222')}`),
  launchCdpBrowser: (cdpUrl) =>
    request('/api/browser/launch-cdp', { method: 'POST', body: JSON.stringify({ cdpUrl }) }),
  unlockProfile: (profileId, kind) =>
    request('/api/browser/unlock-profile', { method: 'POST', body: JSON.stringify({ profileId, kind }) }),
};

export function subscribeRunStream(handlers) {
  const es = new EventSource('/api/runs/stream');
  es.onopen = () => handlers.onState?.('connected');
  es.onerror = () => handlers.onState?.('reconnecting');
  es.addEventListener('snapshot', (e) => handlers.onSnapshot?.(JSON.parse(e.data)));
  es.addEventListener('run-started', (e) => handlers.onStarted?.(JSON.parse(e.data)));
  es.addEventListener('run-log', (e) => handlers.onLog?.(JSON.parse(e.data)));
  es.addEventListener('run-ended', (e) => handlers.onEnded?.(JSON.parse(e.data)));
  return es;
}
