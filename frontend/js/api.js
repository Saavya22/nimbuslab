/* NimbusLab — API client + session storage. */

const KEY = 'nimbus.session';

/**
 * API base URL, in order of precedence:
 *   1. ?api=https://my-api.onrender.com  — remembered in localStorage, so the deployed
 *      Vercel frontend can be pointed at any backend without editing config.js.
 *   2. localStorage "nimbus.apiBase" (set by the query parameter above).
 *   3. window.NIMBUS_CONFIG.apiBase from config.js (empty = same origin).
 */
const API_BASE_KEY = 'nimbus.apiBase';

function rememberApiFromQuery() {
  try {
    const qs = new URLSearchParams(location.search);
    if (!qs.has('api')) return;
    const clean = (qs.get('api') || '').trim().replace(/\/+$/, '');
    if (clean) localStorage.setItem(API_BASE_KEY, clean);
    else localStorage.removeItem(API_BASE_KEY);
    qs.delete('api');
    const rest = qs.toString();
    history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
  } catch { /* storage or history unavailable — ignore */ }
}

const base = () => {
  rememberApiFromQuery();
  let raw = '';
  try { raw = localStorage.getItem(API_BASE_KEY) || ''; } catch { /* ignore */ }
  if (!raw) raw = (window.NIMBUS_CONFIG && window.NIMBUS_CONFIG.apiBase) || '';
  return raw.replace(/\/+$/, '');
};

// Apply ?api= as soon as this module loads, before the first API call and before routing reads the hash.
rememberApiFromQuery();

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data || {};
  }
}

export const session = {
  load() {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  },
  save(s) {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ }
  },
  clear() {
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  },
};

export async function api(method, path, body) {
  const s = session.load();
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (s && s.token) headers.Authorization = `Bearer ${s.token}`;
  let res;
  try {
    res = await fetch(base() + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError('Cannot reach the NimbusLab API. Check your connection and API URL.', 0, {});
  }
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/login')) {
      session.clear();
      window.dispatchEvent(new CustomEvent('nb:unauthorized'));
    }
    throw new ApiError((data && (data.error || data.message)) || `Request failed (${res.status})`, res.status, data);
  }
  return data;
}

api.get = (path) => api('GET', path);
api.post = (path, body) => api('POST', path, body);
api.patch = (path, body) => api('PATCH', path, body);
api.del = (path) => api('DELETE', path);
