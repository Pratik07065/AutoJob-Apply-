const REMOTE_CONFIG_KEY = 'aaRemoteConfig';

export function isRemoteHosted() {
  return !/^(127\.0\.0\.1|localhost|\[::1\])$/i.test(window.location.hostname || '');
}

export function getApiConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(REMOTE_CONFIG_KEY) || '{}');
    return {
      baseUrl: String(raw.baseUrl || '').trim().replace(/\/+$/, ''),
      token: String(raw.token || '').trim(),
    };
  } catch (e) {
    return { baseUrl: '', token: '' };
  }
}

export function setApiConfig({ baseUrl = '', token = '' } = {}) {
  const clean = {
    baseUrl: String(baseUrl || '').trim().replace(/\/+$/, ''),
    token: String(token || '').trim(),
  };
  localStorage.setItem(REMOTE_CONFIG_KEY, JSON.stringify(clean));
  return clean;
}

function resolveApiUrl(path) {
  const { baseUrl } = getApiConfig();
  return baseUrl ? `${baseUrl}${path}` : path;
}

function authHeaders(extra = {}) {
  const { token } = getApiConfig();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

async function request(url, options = {}) {
  const fullUrl = resolveApiUrl(url);
  let res;
  try {
    res = await fetch(fullUrl, {
      ...options,
      headers: authHeaders({ 'Content-Type': 'application/json', ...(options.headers || {}) }),
    });
  } catch (networkErr) {
    throw new Error(
      isRemoteHosted()
        ? 'Cannot reach your Backend Server. Click "Backend Connection" to enter your running Tunnel/Server URL.'
        : 'Cannot reach local server (http://127.0.0.1:4310). Keep the terminal or start-ui.bat running and try again.'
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
    err.authRequired = Boolean(data.authRequired || res.status === 401);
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
  testBackendConnection: async (baseUrl, token) => {
    const cleanUrl = String(baseUrl || '').trim().replace(/\/+$/, '');
    const res = await fetch(`${cleanUrl}/api/auth/check`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  },
  exportCsvBlob: async (profileId, dataset) => {
    const res = await fetch(
      resolveApiUrl(`/api/profiles/${encodeURIComponent(profileId)}/export/${encodeURIComponent(dataset)}`),
      { headers: authHeaders() }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'Nothing to export yet.');
    }
    return res.blob();
  },
};

export function subscribeRunStream(handlers) {
  const { token } = getApiConfig();
  const base = resolveApiUrl('/api/runs/stream');
  const streamUrl = token ? `${base}?token=${encodeURIComponent(token)}` : base;
  const es = new EventSource(streamUrl);
  es.onopen = () => handlers.onState?.('connected');
  es.onerror = () => handlers.onState?.('reconnecting');
  es.addEventListener('snapshot', (e) => handlers.onSnapshot?.(JSON.parse(e.data)));
  es.addEventListener('run-started', (e) => handlers.onStarted?.(JSON.parse(e.data)));
  es.addEventListener('run-log', (e) => handlers.onLog?.(JSON.parse(e.data)));
  es.addEventListener('run-ended', (e) => handlers.onEnded?.(JSON.parse(e.data)));
  return es;
}
