// API client. Auth is an HTTP-only session cookie (never readable from JS); every state-changing
// request carries the CSRF header the server requires.
const BASE = import.meta.env.VITE_API_URL || '/api';
const CSRF = { 'x-rag-csrf': '1' };

export class ApiError extends Error {
  constructor(status, message, code, requestId) {
    // Server-side failures carry a short reference that also appears in the server log.
    super(requestId && (status >= 500 || status === 0 || /^provider_/.test(code || '')) ? `${message} (Ref ${requestId})` : message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

// Session-expiry hook: the auth context subscribes and sends the user to the login screen.
const listeners = new Set();
export const onUnauthorized = (fn) => (listeners.add(fn), () => listeners.delete(fn));
const signalUnauthorized = (msg) => listeners.forEach((fn) => fn(msg));

// ---- server availability ------------------------------------------------------------------------
// The API host sleeps when idle (Render free tier) and takes up to a minute to wake. While a safe
// (GET) request is being retried the app shows a calm "Waking up the server" state.
// state: 'ok' | 'waking' | 'down'
let serverState = 'ok';
const serverListeners = new Set();
export const getServerState = () => serverState;
export const onServerState = (fn) => (serverListeners.add(fn), () => serverListeners.delete(fn));
function setServerState(next) {
  if (next === serverState) return;
  serverState = next;
  serverListeners.forEach((fn) => fn(next));
}

const WAKE_DELAYS = [1500, 2500, 4000, 6000, 8000, 10000, 12000, 15000]; // ~60 s in total
const isWakeStatus = (status) => status === 502 || status === 503 || status === 504;
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
});
const WAKING_MESSAGE = 'The server is waking up or restarting. Wait a few seconds and try again.';

async function request(path, { method = 'GET', body, signal, quiet401 = false } = {}) {
  const headers = { ...(method !== 'GET' ? CSRF : {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  // Only idempotent reads are retried automatically; a POST/PATCH/DELETE may already have run.
  const retries = method === 'GET' ? WAKE_DELAYS : [];
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(BASE + path, { method, headers, credentials: 'include', signal, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (attempt < retries.length) {
        setServerState('waking');
        await sleep(retries[attempt], signal);
        continue;
      }
      if (retries.length) setServerState('down');
      throw new ApiError(0, method === 'GET' ? 'Cannot reach the server. Check your connection and try again.' : WAKING_MESSAGE, 'network');
    }
    const data = await res.json().catch(() => ({}));
    // 502/503/504 without our JSON body come from the hosting proxy while the API sleeps or restarts.
    const proxyError = isWakeStatus(res.status) && !data.requestId;
    if (proxyError || (isWakeStatus(res.status) && data.code === 'db_unavailable')) {
      if (attempt < retries.length) {
        setServerState('waking');
        await sleep(retries[attempt], signal);
        continue;
      }
      if (retries.length) setServerState('down');
      throw new ApiError(res.status, data.error || WAKING_MESSAGE, data.code || 'server_unavailable', data.requestId);
    }
    setServerState('ok');
    if (!res.ok) {
      if (res.status === 401 && !quiet401) signalUnauthorized(data.error);
      throw new ApiError(res.status, data.error || `Request failed (${res.status})`, data.code, data.requestId);
    }
    return data;
  }
}

/** Pings the API (with the same wake-up retries) so a sleeping server starts waking immediately. */
export const pingServer = () => request('/health').then(() => true, () => false);

const qs = (params) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** Multipart upload with progress (XHR, because fetch has no upload progress events). */
function uploadFiles(files, { accessPolicy, allowedGroups = [], allowedUsers = [] }, onProgress, paths) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('accessPolicy', accessPolicy);
    form.append('allowedGroups', JSON.stringify(allowedGroups));
    form.append('allowedUsers', JSON.stringify(allowedUsers));
    files.forEach((f, i) => {
      form.append('files', f);
      form.append('paths', paths?.[i] || f.webkitRelativePath || f.relativePath || f.name);
    });
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${BASE}/documents/upload`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('x-rag-csrf', '1');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 401) signalUnauthorized(data.error);
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else if (isWakeStatus(xhr.status) && !data.requestId) reject(new ApiError(xhr.status, 'Upload failed: the server is waking up or restarting. Wait a moment, then upload again.', 'server_unavailable'));
      else reject(new ApiError(xhr.status, data.error || `Upload failed (${xhr.status})`, data.code, data.requestId));
    };
    // Uploads are never retried automatically: the server may already have stored the files.
    xhr.onerror = () => reject(new ApiError(0, 'Upload failed: cannot reach the server. It may be waking up; wait a moment, then upload again.', 'network'));
    xhr.send(form);
  });
}

/** Ask a question and stream the answer (Server-Sent Events over a POST response). */
async function askStream({ question, conversationId }, { onMeta, onSources, onToken, signal }) {
  // Never retried automatically: the question may already have been answered and saved.
  let res;
  try {
    res = await fetch(`${BASE}/chat/ask`, {
      method: 'POST',
      credentials: 'include',
      signal,
      headers: { ...CSRF, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ question, conversationId }),
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, 'Cannot reach the server. It may be waking up; wait a few seconds and ask again.', 'network');
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) signalUnauthorized(data.error);
    if (isWakeStatus(res.status) && !data.requestId) throw new ApiError(res.status, 'The server is waking up or restarting. Wait a few seconds and ask again.', 'server_unavailable');
    throw new ApiError(res.status, data.error || `Request failed (${res.status})`, data.code, data.requestId);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let done = null;
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const event = /^event: (.*)$/m.exec(raw)?.[1];
      const dataLine = /^data: (.*)$/m.exec(raw)?.[1];
      if (!event || dataLine === undefined) continue;
      const data = JSON.parse(dataLine);
      if (event === 'meta') onMeta?.(data);
      else if (event === 'sources') onSources?.(data);
      else if (event === 'token') onToken?.(data);
      else if (event === 'done') done = data;
      else if (event === 'error') throw new ApiError(502, data.error, data.code, data.requestId);
    }
  }
  if (!done) throw new ApiError(502, 'The answer was interrupted (the connection closed early). Please ask again.', 'stream_interrupted');
  return done;
}

export const api = {
  // auth
  me: async () => {
    const s = await request('/auth/session');
    if (!s.authenticated) throw new ApiError(401, s.message || 'Not signed in', s.code);
    return s;
  },
  login: (body) => request('/auth/login', { method: 'POST', body }),
  register: (body) => request('/auth/register', { method: 'POST', body }),
  logout: () => request('/auth/logout', { method: 'POST', quiet401: true }),
  logoutAll: () => request('/auth/logout-all', { method: 'POST' }),
  switchCompany: (companyId) => request('/auth/switch-company', { method: 'POST', body: { companyId } }),
  acceptInvite: (code) => request('/auth/accept-invite', { method: 'POST', body: { code } }),

  // documents
  docMeta: () => request('/documents/meta'),
  documents: (params, signal) => request(`/documents${qs(params)}`, { signal }),
  document: (id) => request(`/documents/${id}`),
  docStatus: (ids) => request(`/documents/status${qs({ ids: ids.join(',') })}`),
  preview: (id, params) => request(`/documents/${id}/preview${qs(params)}`),
  setAccess: (id, body) => request(`/documents/${id}/access`, { method: 'PATCH', body }),
  reprocess: (id) => request(`/documents/${id}/reprocess`, { method: 'POST' }),
  deleteDocument: (id) => request(`/documents/${id}`, { method: 'DELETE' }),
  downloadUrl: (id) => `${BASE}/documents/${id}/download`,
  uploadFiles,

  // chat
  conversations: () => request('/chat/conversations'),
  conversation: (id) => request(`/chat/conversations/${id}`),
  renameConversation: (id, title) => request(`/chat/conversations/${id}`, { method: 'PATCH', body: { title } }),
  deleteConversation: (id) => request(`/chat/conversations/${id}`, { method: 'DELETE' }),
  feedback: (messageId, value) => request(`/chat/messages/${messageId}/feedback`, { method: 'POST', body: { value } }),
  askStream,

  // organisation
  groups: () => request('/org/groups'),
  createGroup: (name) => request('/org/groups', { method: 'POST', body: { name } }),
  deleteGroup: (id) => request(`/org/groups/${id}`, { method: 'DELETE' }),
  directory: () => request('/org/directory'),
  members: () => request('/org/members'),
  updateMember: (id, body) => request(`/org/members/${id}`, { method: 'PATCH', body }),
  invites: () => request('/org/invites'),
  createInvite: (body) => request('/org/invites', { method: 'POST', body }),
  approveInvite: (id) => request(`/org/invites/${id}/approve`, { method: 'POST', body: {} }),
  rejectInvite: (id, reason) => request(`/org/invites/${id}/reject`, { method: 'POST', body: { reason } }),
  revokeInvite: (id) => request(`/org/invites/${id}`, { method: 'DELETE' }),
  audit: (params) => request(`/org/audit${qs(params)}`),

  // settings
  updateProfile: (body) => request('/settings/profile', { method: 'PATCH', body }),
  updatePreferences: (body) => request('/settings/preferences', { method: 'PATCH', body }),
  sessions: () => request('/settings/sessions'),
  revokeSession: (id) => request(`/settings/sessions/${id}`, { method: 'DELETE' }),
  companySettings: () => request('/settings/company'),
  updateCompanySettings: (body) => request('/settings/company', { method: 'PATCH', body }),
  systemInfo: () => request('/settings/system'),

  // notifications
  notifications: (params = {}) => request(`/notifications${qs(params)}`),
  readNotification: (id) => request(`/notifications/${id}/read`, { method: 'POST' }),
  readAllNotifications: () => request('/notifications/read-all', { method: 'POST' }),

  // operational insights (admin)
  queryStats: (params = {}) => request(`/vectors/query-stats${qs(params)}`),
  queries: (params = {}) => request(`/vectors/queries${qs(params)}`),
};
