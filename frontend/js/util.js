/* NimbusLab — tiny DOM/format/UI helpers (no dependencies). */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ------------------------------------------------------------------ numbers */
export const fmt = (n, digits = 2) => {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return Number(n).toLocaleString('en-IN', { maximumFractionDigits: digits });
};

/** Rupee formatting: 2 decimals normally, more precision for tiny amounts. */
export function money(n, symbol = '₹') {
  const v = Number(n) || 0;
  let digits = 2;
  if (v > 0 && v < 1) digits = 4;
  if (v > 0 && v < 0.0001) digits = 6;
  const s = v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: digits });
  return `${symbol}${s}`;
}

export function fmtDur(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return `${h}h ${m}m`;
}

export const fmtHours = (h) => `${(Number(h) || 0).toFixed(2)} h`;

/* ------------------------------------------------------------------ dates */
function toDate(d) { return d instanceof Date ? d : new Date(d); }

export function timeAgo(d) {
  const t = toDate(d).getTime();
  const diff = Math.max(0, Date.now() - t) / 1000;
  if (diff < 5) return 'just now';
  if (diff < 60) return `${Math.floor(diff)}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function fmtTime(d) {
  const x = toDate(d);
  return x.toLocaleTimeString('en-GB', { hour12: false });
}

export function fmtDateTime(d) {
  const x = toDate(d);
  return `${x.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })} · ${x.toLocaleTimeString('en-GB', { hour12: false })}`;
}

export function fmtUtc(d) {
  const s = toDate(d).toISOString();
  return `${s.slice(0, 10)} ${s.slice(11, 19)} UTC`;
}

/* ------------------------------------------------------------------ icons */
const svg = (inner, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">${inner}</svg>`;
export const icons = {
  grid: svg('<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>'),
  server: svg('<rect x="3" y="4" width="18" height="7"/><rect x="3" y="13" width="18" height="7"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>'),
  cpu: svg('<rect x="7" y="7" width="10" height="10"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  receipt: svg('<path d="M6 3h12v18l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5L6 21z"/><path d="M9 8h6M9 12h6M9 16h3"/>'),
  activity: svg('<path d="M3 12h4l2.5-7 5 14 2.5-7h4"/>'),
  sliders: svg('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><rect x="14" y="4" width="4" height="4"/><rect x="8" y="10" width="4" height="4"/><rect x="16" y="16" width="4" height="4"/>'),
  users: svg('<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><path d="M16 5.5a3 3 0 010 5.8M18 14.8c2 .7 3 2.5 3 5.2"/>'),
  refresh: svg('<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 5v6h-6"/>'),
  logout: svg('<path d="M10 4H4v16h6M15 8l4 4-4 4M19 12H9"/>'),
  menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  arrow: svg('<path d="M6 18L18 6M8 6h10v10"/>'),
  play: svg('<path d="M7 4l12 8-12 8z"/>'),
  stop: svg('<rect x="6" y="6" width="12" height="12"/>'),
  trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'),
  move: svg('<path d="M4 12h16M14 6l6 6-6 6"/>'),
  bolt: svg('<path d="M13 2L4 14h6l-1 8 9-12h-6z"/>'),
  chart: svg('<path d="M4 20V4M4 20h16"/><rect x="7" y="11" width="3" height="6"/><rect x="12" y="7" width="3" height="10"/><rect x="17" y="4" width="3" height="13"/>'),
  spark: svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>'),
  clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  alert: svg('<path d="M12 3l10 18H2z"/><path d="M12 10v4.5M12 17.5h.01"/>'),
  check: svg('<path d="M4 12.5l5 5L20 6.5"/>'),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  power: svg('<path d="M12 3v9"/><path d="M6.3 6.8a8 8 0 1011.4 0"/>'),
};

/* ------------------------------------------------------------------ toasts */
export function toast(message, type = 'ok', title) {
  const root = document.getElementById('toasts');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast toast--${type === 'error' ? 'error' : 'ok'}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const tag = title || (type === 'error' ? 'Error' : 'Done');
  el.innerHTML = `<span class="toast__tag">${esc(tag)}</span><span class="toast__msg">${esc(message)}</span>`;
  root.appendChild(el);
  const kill = () => {
    if (!el.isConnected) return;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 260);
  };
  el.addEventListener('click', kill);
  setTimeout(kill, type === 'error' ? 7000 : 4200);
}

/* ------------------------------------------------------------------ modal */
let activeClose = null;

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (activeClose) { const fn = activeClose; activeClose = null; fn(); }
  if (root) root.innerHTML = '';
}

export function openModal({ eyebrow = '', title = '', body = '', actions = [], wide = false, dismissible = true }) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal ${wide ? 'modal--wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      ${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ''}
      <div class="modal__title">${esc(title)}</div>
      <div class="modal__body">${body}</div>
      <div class="modal__actions"></div>
    </div>`;
  const actionsEl = backdrop.querySelector('.modal__actions');
  actions.forEach((a) => {
    const b = document.createElement('button');
    b.className = `btn ${a.variant || ''}`;
    b.type = 'button';
    b.textContent = a.label;
    b.addEventListener('click', async () => {
      if (a.onClick) {
        b.classList.add('is-loading');
        try { await a.onClick(); } finally { b.classList.remove('is-loading'); }
      }
      if (a.close !== false) closeModal();
    });
    actionsEl.appendChild(b);
  });

  const onKey = (e) => { if (e.key === 'Escape' && dismissible) closeModal(); };
  const close = () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; };
  activeClose = close;
  document.addEventListener('keydown', onKey);
  document.body.style.overflow = 'hidden';
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop && dismissible) closeModal(); });
  root.innerHTML = '';
  root.appendChild(backdrop);
  const first = backdrop.querySelector('input, select, textarea, button');
  if (first) setTimeout(() => first.focus(), 30);
}

export function confirmDialog({ title, body = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, eyebrow = 'Please confirm' }) {
  return new Promise((resolve) => {
    let done = false;
    const settle = (v) => { if (!done) { done = true; resolve(v); } };
    openModal({
      eyebrow,
      title,
      body,
      actions: [
        { label: cancelLabel, onClick: () => settle(false) },
        { label: confirmLabel, variant: danger ? 'btn--alert-solid' : 'btn--solid', onClick: () => settle(true) },
      ],
    });
    // if the user closes via backdrop/Escape, treat as cancel
    const root = document.getElementById('modal-root');
    const obs = new MutationObserver(() => {
      if (!root.querySelector('.modal')) { obs.disconnect(); settle(false); }
    });
    obs.observe(root, { childList: true });
  });
}

/* ------------------------------------------------------------------ animation helpers */
export function setButtonLoading(btn, loading) {
  if (!btn) return;
  btn.classList.toggle('is-loading', loading);
  btn.disabled = loading;
}

export function animateNumber(el, to, { duration = 700, decimals = 0, prefix = '', suffix = '' } = {}) {
  if (!el) return;
  const target = Number(to) || 0;
  if (reduceMotion()) {
    el.textContent = `${prefix}${target.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`;
    return;
  }
  const from = Number(el.dataset.value ?? 0);
  el.dataset.value = String(target);
  const t0 = performance.now();
  const tick = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    const cur = from + (target - from) * eased;
    el.textContent = `${prefix}${cur.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`;
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Kick width transitions on every `[data-pct]` bar inside root. */
export function animateBars(root = document) {
  const bars = $$('[data-pct]', root);
  if (!bars.length) return;
  const apply = (bar) => {
    const pct = Math.max(0, Math.min(100, Number(bar.dataset.pct) || 0));
    bar.style.width = `${pct}%`;
    const track = bar.closest('.bar');
    if (track && track.dataset.alertAt && pct >= Number(track.dataset.alertAt)) track.classList.add('bar--alert');
  };
  if (reduceMotion()) { bars.forEach(apply); return; }
  requestAnimationFrame(() => requestAnimationFrame(() => bars.forEach(apply)));
}

export function debounce(fn, ms = 250) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export function initials(name = '') {
  return String(name).split(/[\s-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || 'NB';
}

export function stateChip(state) {
  const map = { Running: 'chip--run', Stopped: 'chip--stop', Terminated: 'chip--term' };
  const dot = state === 'Running' ? '<i class="chip__dot"></i>' : '';
  return `<span class="chip ${map[state] || 'chip--ghost'}">${dot}${esc(state || '—')}</span>`;
}

export const imageName = (id) => ({
  'ubuntu-24.04': 'Ubuntu 24.04 LTS',
  'debian-12': 'Debian 12',
  'rocky-9': 'Rocky Linux 9',
  'windows-server-2022': 'Windows Server 2022',
  'fedora-40': 'Fedora 40 Workstation',
}[id] || id || '—');
