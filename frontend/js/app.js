/* NimbusLab — SPA shell: session, login, routing, polling, shared VM actions. */
import { api, session } from './api.js';
import { esc, icons, $, $$, initials, toast, openModal, closeModal, confirmDialog, setButtonLoading, fmtTime } from './util.js';
import { overviewView, vmsView, createView, eventsView, setVmTenantFilter } from './views-shared.js';
import { hostsView, tenantsView, optimiseView } from './views-admin.js';
import { billView } from './views-bill.js';

const state = {
  session: null,
  meta: null,
  route: null,
  renderSeq: 0,
  busy: false,
  pollTimer: null,
  clockTimer: null,
};

const ROUTES = {
  admin: [
    { section: 'Workspace' },
    { name: 'overview', label: 'Overview', icon: icons.grid, view: overviewView },
    { name: 'hosts', label: 'Hosts', icon: icons.server, view: hostsView },
    { name: 'vms', label: 'VMs', icon: icons.cpu, view: vmsView },
    { name: 'create', label: 'Create VM', icon: icons.plus, view: createView },
    { section: 'Control' },
    { name: 'tenants', label: 'Tenants & bills', icon: icons.users, view: tenantsView },
    { name: 'optimise', label: 'Optimise', icon: icons.bolt, view: optimiseView },
    { name: 'events', label: 'Event log', icon: icons.activity, view: eventsView },
  ],
  tenant: [
    { section: 'Workspace' },
    { name: 'overview', label: 'Overview', icon: icons.grid, view: overviewView },
    { name: 'vms', label: 'My VMs', icon: icons.cpu, view: vmsView },
    { name: 'create', label: 'New VM', icon: icons.plus, view: createView },
    { section: 'Account' },
    { name: 'bill', label: 'My bill', icon: icons.receipt, view: billView },
    { name: 'events', label: 'Activity', icon: icons.activity, view: eventsView },
  ],
};

const routes = () => ROUTES[state.session?.user?.role] || ROUTES.tenant;
const routeDefs = () => routes().filter((r) => r.name);
const currentDef = () => routeDefs().find((r) => r.name === state.route) || routeDefs()[0];

/* ==========================================================================
   BOOT
   ========================================================================== */
async function boot() {
  window.addEventListener('nb:unauthorized', () => {
    stopTimers();
    state.session = null;
    state.meta = null;
    closeModal();
    showLogin('Your session expired or is invalid. Please sign in again.');
  });
  window.addEventListener('hashchange', () => { if (state.session) onRoute(); });

  const saved = session.load();
  if (saved && saved.token) {
    state.session = saved;
    try {
      await loadMeta();
      enterApp();
      return;
    } catch {
      session.clear();
      state.session = null;
    }
  }
  showLogin();
}

async function loadMeta() {
  state.meta = await api.get('/api/meta');
}

/* ==========================================================================
   LOGIN
   ========================================================================== */
function showLogin(notice) {
  clearInterval(state.clockTimer);
  closeModal();
  const demos = (state.meta && state.meta.demoAccounts) || [
    { role: 'admin', username: 'admin', password: 'admin123' },
    { role: 'tenant', username: 'cse-lab', password: 'lab123' },
    { role: 'tenant', username: 'aiml-club', password: 'lab123' },
  ];
  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="login">
      <section class="login__left">
        <div class="login__brandline"><span class="logo-mark"><i></i><i></i><i></i><i></i></span> NimbusLab / Mini IaaS Console</div>
        <div class="login__hero">
          <div class="kicker">Cloud Hackathon 2026 · Problem 01</div>
          <div class="brand-big">Nimbus<br /><span class="outline">Lab</span><span class="accent">.</span></div>
          <p class="login__tag"><b>Request a virtual machine.</b> NimbusLab places it on a pool of simulated hosts, tracks its lifecycle, migrates it live and bills every tenant for exactly what ran.</p>
          <div class="login__facts">
            <div class="login__fact"><b>4</b><span>Physical hosts</span></div>
            <div class="login__fact"><b>16C / 32G</b><span>Per host</span></div>
            <div class="login__fact"><b>1.5×</b><span>CPU overcommit</span></div>
            <div class="login__fact"><b>₹3 + ₹0.50</b><span>Per vCPU-h + GB-h</span></div>
          </div>
        </div>
        <div>
          <div class="ticker"><div class="ticker__track">
            ${'<span>Virtualization</span><span>Resource pooling</span><span>Multi-tenancy</span><span>On-demand self-service</span><span>Measured service</span><span>Elasticity</span>'.repeat(2)}
          </div></div>
          <div class="login__left-foot"><span>ABES Engineering College · Dept. of CSE</span><span>Node.js · Neon Postgres · Vercel</span></div>
        </div>
      </section>

      <section class="login__right">
        <div class="login__top"><span class="dot dot--live"></span> API online</div>
        <form class="login__form" id="login-form" novalidate>
          <span class="label label--ink">Console access</span>
          <h1>Sign in.</h1>
          <p class="lead">Admins see the whole pool and every tenant. Tenants see only their own VMs, events and bill.</p>
          ${notice ? `<div class="banner banner--error login__error"><span class="banner__mark">!</span><div><div class="banner__title">Notice</div><div class="banner__body">${esc(notice)}</div></div></div>` : ''}
          <div class="field">
            <label class="label label--ink" for="lg-user">Username</label>
            <input class="input" id="lg-user" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="admin or cse-lab" />
          </div>
          <div class="field">
            <label class="label label--ink" for="lg-pass">Password</label>
            <input class="input" id="lg-pass" name="password" type="password" autocomplete="current-password" placeholder="••••••••" />
          </div>
          <div id="login-error"></div>
          <button class="btn btn--solid btn--lg btn--block" type="submit" id="login-btn">Sign in ${icons.arrow}</button>

          <div class="demo-box">
            <div class="demo-box__head"><span class="label label--ink">Demo access for evaluators</span><span class="label">click to use</span></div>
            ${demos.map((d) => `
              <div class="demo-row">
                <span><span class="chip ${d.role === 'admin' ? 'chip--run' : 'chip--ghost'}">${d.role}</span> <code>${esc(d.username)}</code> / <code>${esc(d.password)}</code></span>
                <button type="button" class="btn" data-demo-user="${esc(d.username)}" data-demo-pass="${esc(d.password)}">Use</button>
              </div>`).join('')}
          </div>
        </form>
        <div class="login__foot">Serverless API · Neon Postgres · Free tier only</div>
      </section>
    </div>`;

  const form = $('#login-form', app);
  const userEl = $('#lg-user', app);
  const passEl = $('#lg-pass', app);
  const btn = $('#login-btn', app);

  const doLogin = async (username, password) => {
    const errBox = $('#login-error', app);
    errBox.innerHTML = '';
    if (!username || !password) {
      errBox.innerHTML = '<div class="banner banner--error mt-16"><span class="banner__mark">!</span><div><div class="banner__title">Missing details</div><div class="banner__body">Enter both username and password.</div></div></div>';
      return;
    }
    setButtonLoading(btn, true);
    try {
      const res = await api.post('/api/auth/login', { username, password });
      state.session = { token: res.token, user: res.user };
      session.save(state.session);
      if (!state.meta) await loadMeta();
      if (!location.hash || location.hash === '#') location.hash = '#/overview';
      enterApp();
    } catch (err) {
      setButtonLoading(btn, false);
      errBox.innerHTML = `<div class="banner banner--error mt-16"><span class="banner__mark">!</span><div><div class="banner__title">Sign-in failed</div><div class="banner__body">${esc(err.message || 'Invalid username or password')}</div></div></div>`;
      btn.disabled = false;
    }
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    doLogin(userEl.value.trim(), passEl.value);
  });
  $$('[data-demo-user]', app).forEach((b) => b.addEventListener('click', () => {
    userEl.value = b.dataset.demoUser;
    passEl.value = b.dataset.demoPass;
    doLogin(b.dataset.demoUser, b.dataset.demoPass);
  }));
  setTimeout(() => userEl.focus(), 60);
}

/* ==========================================================================
   APP SHELL
   ========================================================================== */
function enterApp() {
  const user = state.session.user;
  const defs = routeDefs();
  let idx = 0;
  const navHTML = routes().map((r) => {
    if (r.section) return `<div class="nav-label">${esc(r.section)}</div>`;
    idx += 1;
    return `<a class="nav-item" href="#/${r.name}" data-route="${r.name}"><span class="num">${String(idx).padStart(2, '0')}</span>${r.icon}<span>${esc(r.label)}</span></a>`;
  }).join('');

  document.getElementById('app').innerHTML = `
    <div class="shell">
      <aside class="sidebar" id="sidebar">
        <a class="sidebar__brand" href="#/overview">
          <span class="logo-mark"><i></i><i></i><i></i><i></i></span>
          <span class="word">NimbusLab<small>Mini IaaS console</small></span>
        </a>
        <nav class="sidebar__nav" aria-label="Primary">${navHTML}</nav>
        <div class="sidebar__foot">
          <div class="sidebar__user">
            <span class="sidebar__avatar">${esc(initials(user.displayName || user.username))}</span>
            <div style="min-width:0"><b>${esc(user.displayName || user.username)}</b><span>${user.role === 'admin' ? 'Administrator' : `Tenant · ${esc(user.tenantId)}`}</span></div>
          </div>
          <button class="btn btn--sm sidebar__logout" id="logout-btn" type="button">${icons.logout}Sign out</button>
          <div class="sidebar__meta">4 HOSTS · 16C / 32G · 1.5× CPU<br />₹3 / vCPU-h + ₹0.50 / GB-h</div>
        </div>
      </aside>
      <div class="sidebar-scrim hidden" id="scrim"></div>
      <div class="main">
        <header class="topbar">
          <div class="topbar__left">
            <button class="icon-btn menu-btn" id="menu-btn" type="button" aria-label="Open navigation">${icons.menu}</button>
            <span class="topbar__crumb">NIMBUSLAB <span class="muted">/</span> <b id="crumb">OVERVIEW</b></span>
          </div>
          <div class="topbar__right">
            <span class="live-pill"><span class="dot dot--live"></span> live</span>
            <span class="clock" id="clock">--:--:--</span>
            <button class="icon-btn" id="refresh-btn" type="button" title="Refresh" aria-label="Refresh">${icons.refresh}</button>
          </div>
        </header>
        <main class="content"><div id="view-root"></div></main>
      </div>
    </div>`;

  // sidebar (mobile) toggle
  const sidebar = $('#sidebar');
  const scrim = $('#scrim');
  const closeSidebar = () => { sidebar.classList.remove('is-open'); scrim.classList.add('hidden'); };
  $('#menu-btn').addEventListener('click', () => { sidebar.classList.toggle('is-open'); scrim.classList.toggle('hidden'); });
  scrim.addEventListener('click', closeSidebar);
  $$('.nav-item', sidebar).forEach((a) => a.addEventListener('click', (e) => {
    closeSidebar();
    if (a.dataset.route === state.route) { e.preventDefault(); onRoute(); }
  }));

  $('#logout-btn').addEventListener('click', () => {
    session.clear();
    state.session = null;
    state.route = null;
    stopTimers();
    history.replaceState(null, '', location.pathname);
    showLogin();
  });

  $('#refresh-btn').addEventListener('click', () => {
    const icon = $('#refresh-btn svg');
    if (icon) { icon.classList.add('spin-once'); setTimeout(() => icon.classList.remove('spin-once'), 550); }
    const def = currentDef();
    if (def) loadView(def, { silent: false });
  });

  // clock
  const clock = $('#clock');
  const tick = () => { clock.textContent = `${fmtTime(new Date())} LOCAL`; };
  tick();
  clearInterval(state.clockTimer);
  state.clockTimer = setInterval(tick, 1000);

  // always start fresh at overview after login unless a valid hash exists
  const wanted = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  if (!defs.some((d) => d.name === wanted)) {
    history.replaceState(null, '', '#/overview');
  }
  onRoute();
}

function stopTimers() {
  clearInterval(state.pollTimer);
  clearInterval(state.clockTimer);
  state.pollTimer = null;
}

/* ==========================================================================
   ROUTING
   ========================================================================== */
function onRoute() {
  if (!state.session) return;
  const defs = routeDefs();
  let name = (location.hash || '').replace(/^#\/?/, '').split('?')[0] || 'overview';
  if (!defs.some((d) => d.name === name)) {
    name = 'overview';
    history.replaceState(null, '', '#/overview');
  }
  state.route = name;
  const def = defs.find((d) => d.name === name);
  $$('.nav-item').forEach((a) => a.classList.toggle('is-active', a.dataset.route === name));
  const crumb = $('#crumb');
  if (crumb) crumb.textContent = def.label.toUpperCase();
  document.title = `${def.label} · NimbusLab`;
  loadView(def, { silent: false });
}

async function loadView(def, { silent = false } = {}) {
  const root = document.getElementById('view-root');
  if (!root) return;
  clearInterval(state.pollTimer);
  const seq = ++state.renderSeq;
  state.busy = true;
  try {
    const page = document.createElement('div');
    page.className = `page ${silent ? 'is-silent' : ''}`;
    page.style.animation = silent ? 'none' : '';
    root.replaceChildren(page);
    await def.view.render(page, makeCtx());
  } catch (err) {
    if (seq === state.renderSeq && err.status !== 401) {
      root.innerHTML = `
        <div class="page">
          <div class="banner banner--error">
            <span class="banner__mark">!</span>
            <div class="grow">
              <div class="banner__title">Could not load this view</div>
              <div class="banner__body">${esc(err.message || 'Unexpected error')}</div>
              <button class="btn btn--sm mt-12" id="retry-btn" type="button">Retry</button>
            </div>
          </div>
        </div>`;
      $('#retry-btn', root)?.addEventListener('click', () => loadView(def, { silent: false }));
    }
  } finally {
    if (seq === state.renderSeq) {
      state.busy = false;
      schedulePoll(def);
    }
  }
}

function schedulePoll(def) {
  clearInterval(state.pollTimer);
  if (!def.view.autoRefresh) return;
  state.pollTimer = setInterval(() => {
    if (document.hidden || state.busy || state.route !== def.name) return;
    if (document.querySelector('.modal-backdrop')) return;
    const active = document.activeElement;
    if (active && ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName)) return;
    if (window.getSelection && String(window.getSelection()).length > 0) return;
    loadView(def, { silent: true });
  }, 10000);
}

/* ==========================================================================
   SHARED CONTEXT + ACTIONS
   ========================================================================== */
function makeCtx() {
  const ctx = {
    user: state.session.user,
    meta: state.meta,
    admin: state.session.user.role === 'admin',
    navigate: (hash) => { location.hash = hash; },
    refresh: () => { const def = currentDef(); if (def) loadView(def, { silent: false }); },
    vmAction: async (vm, action, extra = {}) => {
      try {
        const res = await api.patch(`/api/vms/${vm._id}`, { action, ...extra });
        let msg = `${vm.name} updated.`;
        if (action === 'start') msg = res.migrated ? `${vm.name} restarted on ${res.to} — auto-migrated from ${res.from} because its host was full.` : `${vm.name} is running again on ${res.vm?.hostId || vm.hostId}.`;
        else if (action === 'stop') msg = `${vm.name} stopped — CPU and RAM released, host slot kept.`;
        else if (action === 'terminate') msg = `${vm.name} terminated — resources released and its Running period closed.`;
        else if (action === 'migrate') msg = `${vm.name} live-migrated to ${res.vm?.hostId}.`;
        toast(msg, 'ok', `VM ${action}`);
        ctx.refresh();
        return res;
      } catch (err) {
        toast(err.message || 'Action failed', 'error', `VM ${action} failed`);
        // refresh anyway so the UI reflects the true state
        if (err.status === 409 || err.status === 404) ctx.refresh();
        return null;
      }
    },
    openMigrate: (vm) => openMigrateModal(vm, ctx),
    confirmTerminate: (vm) => confirmDialog({
      eyebrow: 'Terminate virtual machine',
      title: `Terminate "${vm.name}"?`,
      confirmLabel: 'Terminate VM',
      danger: true,
      body: `
        <div class="kv"><span>Spec</span><b>${vm.vcpu} vCPU · ${vm.ramGB} GB RAM</b></div>
        <div class="kv"><span>Tenant</span><b>${esc(vm.tenantId)}</b></div>
        <div class="kv"><span>Host</span><b>${esc(vm.hostId || vm.lastHostId || '—')}</b></div>
        <div class="kv"><span>State</span><b>${esc(vm.state)}</b></div>
        <p class="small muted mt-12">Terminating frees the VM's vCPU and RAM immediately and closes its open Running period. The VM's record and billing history are kept.</p>`,
    }),
    confirm: (opts) => confirmDialog(opts),
  };
  return ctx;
}

async function openMigrateModal(vm, ctx) {
  let hosts;
  try {
    hosts = (await api.get('/api/hosts')).hosts;
  } catch (err) {
    toast(err.message || 'Could not load hosts', 'error', 'Migrate');
    return;
  }
  const targets = hosts.filter((h) => h.id !== vm.hostId);
  const eligible = targets.filter((h) => h.free.vcpu >= vm.vcpu && h.free.ramGB >= vm.ramGB);
  const defaultTarget = eligible[0]?.id;

  const options = targets.map((h) => {
    const ok = h.free.vcpu >= vm.vcpu && h.free.ramGB >= vm.ramGB;
    const note = ok
      ? `${fmtN(h.free.vcpu)} vCPU · ${fmtN(h.free.ramGB)} GB free${h.state === 'off' ? ' · will power on' : ''}`
      : `only ${fmtN(h.free.vcpu)} vCPU / ${fmtN(h.free.ramGB)} GB free — not enough`;
    return `
      <label class="radio-card" style="${ok ? '' : 'opacity:.42;pointer-events:none'}" data-target="${esc(h.id)}">
        <input type="radio" name="mig-target" value="${esc(h.id)}" ${ok && h.id === defaultTarget ? 'checked' : ''} ${ok ? '' : 'disabled'} />
        <span class="radio-card__name">${esc(h.id.toUpperCase())} <span class="muted" style="font-weight:500">· ${esc(h.name || '')}</span></span>
        <span class="radio-card__meta">${esc(note)}</span>
      </label>`;
  }).join('');

  openModal({
    eyebrow: 'Live migration',
    title: `Move "${vm.name}"`,
    body: `
      <p class="small muted">A running VM can be moved only to a host with room for its full vCPU and RAM. Billing continues without interruption; the move is written to the event log.</p>
      <div class="kv mt-12"><span>VM</span><b>${vm.vcpu} vCPU · ${vm.ramGB} GB RAM · ${esc(vm.state)}</b></div>
      <div class="kv"><span>Current host</span><b>${esc(vm.hostId)}</b></div>
      ${targets.length ? `<div class="radio-grid mt-16" id="mig-options">${options}</div>` : '<p class="small muted mt-16">There are no other hosts in the pool.</p>'}
      ${targets.length && !eligible.length ? '<div class="banner banner--error mt-16"><span class="banner__mark">!</span><div><div class="banner__title">No host has room</div><div class="banner__body">Free capacity on another host (stop a VM, or consolidate) before migrating this one.</div></div></div>' : ''}`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Migrate VM',
        variant: 'btn--solid',
        onClick: async () => {
          const sel = document.querySelector('input[name="mig-target"]:checked');
          if (!sel) { toast('Pick a target host first.', 'error', 'Migrate'); return; }
          try {
            const res = await api.patch(`/api/vms/${vm._id}`, { action: 'migrate', targetHostId: sel.value });
            toast(`${vm.name} live-migrated ${res.from || vm.hostId} → ${res.vm.hostId}.`, 'ok', 'Migrated');
            closeModal();
            ctx.refresh();
          } catch (err) {
            toast(err.message || 'Migration rejected', 'error', 'Migration rejected');
          }
        },
      },
    ],
  });
}

function fmtN(n) {
  const x = Number(n) || 0;
  return Number.isInteger(x) ? String(x) : x.toFixed(1);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
