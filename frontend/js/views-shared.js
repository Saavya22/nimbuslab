/* NimbusLab — views shared by admin and tenants: overview, VMs, create, events. */
import { api } from './api.js';
import { esc, fmt, money, stateChip, icons, imageName, timeAgo, fmtDateTime, fmtDur, toast, $, $$, animateBars, animateNumber } from './util.js';
import { pageHead, sectionHead, kpi, hostCard, eventsList, vmTableRow, vmSpec, hydrate, meter, eventTypeClass, eventMarkClass } from './components.js';

const nf = (n, d = 1) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: d });

/* ==========================================================================
   OVERVIEW
   ========================================================================== */
export const overviewView = {
  autoRefresh: true,
  async render(root, ctx) {
    if (ctx.admin) await renderAdminOverview(root, ctx);
    else await renderTenantOverview(root, ctx);
  },
};

async function renderAdminOverview(root, ctx) {
  const [data, ev] = await Promise.all([api.get('/api/hosts'), api.get('/api/events?limit=9')]);
  const { hosts, energy, placementPolicy } = data;
  const on = hosts.filter((h) => h.state === 'on');
  const totalVcpu = hosts.reduce((s, h) => s + h.virtual.vcpu, 0);
  const usedVcpu = hosts.reduce((s, h) => s + h.used.vcpu, 0);
  const totalRam = hosts.reduce((s, h) => s + h.virtual.ramGB, 0);
  const usedRam = hosts.reduce((s, h) => s + h.used.ramGB, 0);
  const running = hosts.reduce((s, h) => s + h.runningCount, 0);
  const stopped = hosts.reduce((s, h) => s + h.stoppedCount, 0);
  const policyLabel = placementPolicy === 'best-fit' ? 'Best-Fit' : 'First-Fit';

  root.innerHTML = `
    ${pageHead({
      eyebrow: 'Workspace / Overview',
      title: 'The pool, at a glance.',
      sub: `Four simulated hosts, ${totalVcpu} vCPU after ${fmt(hosts[0]?.overcommit ?? 1.5, 2)}× overcommit and ${totalRam} GB of RAM. Placement is currently <b>${policyLabel}</b>.`,
      actions: `<a class="btn btn--solid" href="#/create">${icons.plus}Create VM</a><a class="btn" href="#/hosts">${icons.server}Hosts</a>`,
    })}

    <div class="kpi-grid">
      ${kpi({ label: 'Hosts online', value: on.length, suffix: ` / ${hosts.length}`, note: `${hosts.length - on.length} powered off · ${fmt(energy.kwSavedNow, 2)} kW saved`, icon: icons.server })}
      ${kpi({ label: 'vCPU allocated', value: usedVcpu, suffix: ` / ${totalVcpu}`, note: `${totalVcpu ? Math.round((usedVcpu / totalVcpu) * 100) : 0}% of virtual capacity`, icon: icons.cpu })}
      ${kpi({ label: 'RAM allocated', value: usedRam, suffix: ` / ${totalRam} GB`, decimals: usedRam % 1 ? 1 : 0, note: 'RAM is never overcommitted', icon: icons.sliders })}
      ${kpi({ label: 'VMs running', value: running, note: `${stopped} stopped · placed but not billed`, icon: icons.activity })}
    </div>

    ${sectionHead({
      idx: '01', title: 'Host pool',
      note: `<span class="mono" style="font-size:11px">PHYSICAL 16C / 32GB → VIRTUAL 24 vCPU / 32GB</span>`,
      right: `<a class="btn btn--sm" href="#/hosts">Open hosts ${icons.arrow}</a>`,
    })}
    <div class="host-grid">
      ${hosts.map((h, i) => hostCard(h, { index: i })).join('')}
    </div>

    <div class="overview-grid mt-32">
      <div>
        ${sectionHead({ idx: '02', title: 'Recent activity', right: `<a class="btn btn--sm" href="#/events">Full event log ${icons.arrow}</a>` })}
        <div class="card">${eventsList(ev.events, { compact: true })}</div>
      </div>
      <div>
        ${sectionHead({ idx: '03', title: 'Quick actions' })}
        <div class="quick-links">
          <a class="quick-link" href="#/create"><span class="label">Provision</span><b>Create a VM</b><span class="arrow">↗</span></a>
          <a class="quick-link" href="#/vms"><span class="label">Manage</span><b>All VMs</b><span class="arrow">↗</span></a>
          <a class="quick-link" href="#/tenants"><span class="label">Metering</span><b>Tenants &amp; bills</b><span class="arrow">↗</span></a>
          <a class="quick-link" href="#/optimise"><span class="label">Efficiency</span><b>Consolidate &amp; scale</b><span class="arrow">↗</span></a>
        </div>
        <div class="card card--dark mt-16">
          <div class="row row--between">
            <span class="label">Energy saved</span>
            <span class="chip chip--ghost" style="border-color:#4a4a46">${energy.hostsOff} host${energy.hostsOff === 1 ? '' : 's'} off</span>
          </div>
          <div class="pool-total__big mt-16">${fmt(energy.kwSavedNow, 2)}<small>kW saved now</small></div>
          <div class="row row--between mt-16 small">
            <span class="muted">${fmt(energy.kwhSaved, 2)} kWh saved since power-off</span>
            <a href="#/optimise" class="mono" style="letter-spacing:.08em;text-transform:uppercase;font-size:10.5px;border-bottom:1px solid currentColor">Optimise →</a>
          </div>
        </div>
      </div>
    </div>

    ${siteFoot()}`;
  hydrate(root);
}

async function renderTenantOverview(root, ctx) {
  const tenantId = ctx.user.tenantId;
  const [vmData, bill, ev] = await Promise.all([
    api.get('/api/vms'),
    api.get(`/api/tenants/${tenantId}/bill`),
    api.get('/api/events?limit=8'),
  ]);
  const vms = vmData.vms;
  const active = vms.filter((v) => v.state !== 'Terminated');
  const running = vms.filter((v) => v.state === 'Running');
  const stopped = vms.filter((v) => v.state === 'Stopped');
  const vcpuUsed = running.reduce((s, v) => s + v.vcpu, 0);
  const ramUsed = running.reduce((s, v) => s + v.ramGB, 0);
  const tenantName = ctx.meta.tenants.find((t) => t.id === tenantId)?.name || tenantId;

  root.innerHTML = `
    ${pageHead({
      eyebrow: `Tenant / ${tenantName}`,
      title: `Welcome back, ${esc(ctx.user.displayName || tenantId)}.`,
      sub: 'This is your isolated slice of the cloud. You only see your own VMs, events and bill.',
      actions: `<a class="btn btn--solid" href="#/create">${icons.plus}New VM</a><a class="btn" href="#/bill">${icons.receipt}My bill</a>`,
    })}

    <div class="kpi-grid">
      ${kpi({ label: 'Active VMs', value: active.length, note: `${running.length} running · ${stopped.length} stopped`, icon: icons.grid })}
      ${kpi({ label: 'vCPU in use', value: vcpuUsed, note: 'counted only while Running', icon: icons.cpu })}
      ${kpi({ label: 'RAM in use', value: ramUsed, decimals: ramUsed % 1 ? 1 : 0, suffix: ' GB', note: 'released when stopped', icon: icons.sliders })}
      ${kpi({ label: 'Current bill', value: bill.totalExact, prefix: '₹', decimals: bill.totalExact > 0 && bill.totalExact < 1 ? 4 : 2, note: `${fmt(bill.usage.vcpuHours, 3)} vCPU-h · ${fmt(bill.usage.gbHours, 3)} GB-h`, icon: icons.receipt })}
    </div>

    ${sectionHead({
      idx: '01', title: 'My machines',
      right: `<a class="btn btn--sm" href="#/vms">Manage VMs ${icons.arrow}</a>`,
    })}
    ${vms.length ? `
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Name</th><th>Image</th><th>Spec</th><th>State</th><th>Host</th><th class="right">Actions</th></tr></thead>
          <tbody>
            ${vms.slice(0, 8).map((vm, i) => vmTableRow(vm, { index: i, admin: false })).join('')}
          </tbody>
        </table>
      </div>` : `
      <div class="empty">
        <div class="empty__title">You have no virtual machines yet</div>
        <div class="empty__text">Create one and NimbusLab will place it on the best host automatically.</div>
        <a class="btn btn--solid mt-16" href="#/create">${icons.plus}Create your first VM</a>
      </div>`}

    <div class="overview-grid mt-32">
      <div>
        ${sectionHead({ idx: '02', title: 'My recent activity', right: `<a class="btn btn--sm" href="#/events">Full log ${icons.arrow}</a>` })}
        <div class="card">${eventsList(ev.events, { compact: true })}</div>
      </div>
      <div>
        ${sectionHead({ idx: '03', title: 'Quick actions' })}
        <div class="quick-links">
          <a class="quick-link" href="#/create"><span class="label">Provision</span><b>Create a VM</b><span class="arrow">↗</span></a>
          <a class="quick-link" href="#/vms"><span class="label">Manage</span><b>My machines</b><span class="arrow">↗</span></a>
          <a class="quick-link" href="#/bill"><span class="label">Metering</span><b>My bill</b><span class="arrow">↗</span></a>
          <a class="quick-link" href="#/events"><span class="label">Audit</span><b>Activity log</b><span class="arrow">↗</span></a>
        </div>
        <div class="card card--dark mt-16">
          <span class="label">How you are billed</span>
          <p class="mt-12" style="font-size:13px;line-height:1.6">Only <b>Running</b> periods count. Stopped VMs keep their host slot but cost nothing, and bills are rebuilt from the event log every time you open them.</p>
          <div class="mono mt-16" style="font-size:11px;letter-spacing:.06em;color:#a3a198">₹${bill.rates.perVcpuHour}/vCPU-h + ₹${bill.rates.perGbHour}/GB-h</div>
        </div>
      </div>
    </div>

    ${siteFoot()}`;
  hydrate(root);
  bindVmTableActions(root, ctx, vms);
}

/* ==========================================================================
   VMS
   ========================================================================== */
const vmFilter = { state: '', tenant: '' };

/** Used by the admin Tenants view to jump straight to one tenant's VMs. */
export function setVmTenantFilter(tenantId) {
  vmFilter.state = '';
  vmFilter.tenant = tenantId || '';
}

export const vmsView = {
  autoRefresh: true,
  async render(root, ctx) {
    const data = await api.get('/api/vms');
    const all = data.vms;
    const states = ['Running', 'Stopped', 'Terminated'];
    const shown = all.filter((v) => (!vmFilter.state || v.state === vmFilter.state) && (!vmFilter.tenant || v.tenantId === vmFilter.tenant));
    const policyNote = ctx.admin ? 'Every VM across all tenants. Stop, restart, live-migrate or terminate.' : 'Every VM that belongs to your tenant. Stop, restart or terminate.';

    root.innerHTML = `
      ${pageHead({
        eyebrow: ctx.admin ? 'Workspace / Virtual machines' : 'Tenant / My machines',
        title: ctx.admin ? 'Virtual machines.' : 'My machines.',
        sub: policyNote,
        actions: `<a class="btn btn--solid" href="#/create">${icons.plus}New VM</a>`,
      })}

      <div class="row row--between row--wrap mb-16">
        <div class="row row--wrap">
          <div class="segment" id="vm-state-filter">
            <button type="button" data-state="" class="${vmFilter.state === '' ? 'is-active' : ''}">All · ${all.length}</button>
            ${states.map((s) => `<button type="button" data-state="${s}" class="${vmFilter.state === s ? 'is-active' : ''}">${s} · ${all.filter((v) => v.state === s).length}</button>`).join('')}
          </div>
          ${ctx.admin ? `
          <select class="select" id="vm-tenant-filter" style="width:auto;min-width:180px;padding-top:8px;padding-bottom:8px;font-family:var(--font-mono);font-size:11.5px" aria-label="Filter by tenant">
            <option value="">All tenants</option>
            ${ctx.meta.tenants.map((t) => `<option value="${esc(t.id)}" ${vmFilter.tenant === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
          </select>` : ''}
        </div>
        <span class="label">Showing ${shown.length} of ${all.length}</span>
      </div>

      ${shown.length ? `
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Name</th>
              ${ctx.admin ? '<th>Tenant</th>' : ''}
              <th>OS image</th><th>Spec</th><th>State</th><th>Host</th><th class="right">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${shown.map((vm, i) => vmTableRow(vm, { index: i, admin: ctx.admin })).join('')}
          </tbody>
        </table>
      </div>` : `
      <div class="empty">
        <div class="empty__title">${all.length ? 'No VMs match this filter' : 'No virtual machines yet'}</div>
        <div class="empty__text">${all.length ? 'Clear the filters or pick another state.' : 'Create one and it will be placed on a host by the active policy.'}</div>
        ${all.length ? '' : `<a class="btn btn--solid mt-16" href="#/create">${icons.plus}Create a VM</a>`}
      </div>`}

      <p class="hint mt-16">Tip: a stopped VM keeps its host placement. If that host is full at restart, NimbusLab auto-migrates it to another host — or rejects the restart with the exact reason.</p>

      ${siteFoot()}`;

    bindVmTableActions(root, ctx, shown);
    $$('#vm-state-filter button', root).forEach((b) => b.addEventListener('click', () => {
      vmFilter.state = b.dataset.state;
      ctx.refresh();
    }));
    const tf = $('#vm-tenant-filter', root);
    if (tf) tf.addEventListener('change', () => { vmFilter.tenant = tf.value; ctx.refresh(); });
  },
};

function bindVmTableActions(root, ctx, vms) {
  const byId = new Map(vms.map((v) => [v._id, v]));
  $$('[data-act]', root).forEach((btn) => btn.addEventListener('click', () => {
    const vm = byId.get(btn.dataset.id);
    if (!vm) return;
    handleVmAction(ctx, vm, btn.dataset.act);
  }));
}

async function handleVmAction(ctx, vm, act) {
  if (act === 'migrate') { ctx.openMigrate(vm); return; }
  if (act === 'terminate') {
    const ok = await ctx.confirmTerminate(vm);
    if (!ok) return;
    await ctx.vmAction(vm, 'terminate');
    return;
  }
  await ctx.vmAction(vm, act);
}

/* ==========================================================================
   CREATE VM
   ========================================================================== */
let cr = null; // in-memory state of the create form (view is not auto-refreshed)

export const createView = {
  autoRefresh: false,
  async render(root, ctx) {
    const m = ctx.meta;
    const params = m.params;
    let hosts = null;
    let policy = m.placementPolicy || params.defaultPolicy;
    if (ctx.admin) {
      const d = await api.get('/api/hosts');
      hosts = d.hosts;
      policy = d.placementPolicy;
    }
    cr = {
      vcpu: 2, ramGB: 4, image: m.images[0].id,
      tenantId: ctx.admin ? '' : ctx.user.tenantId,
      hosts, policy, result: null, ai: null,
    };
    root.innerHTML = renderCreateHTML(root, ctx, m);
    bindCreate(root, ctx, m);
    hydrate(root);
  },
};

function renderCreateHTML(root, ctx, m) {
  const { images, tenants, params, limits } = m;
  const tenantName = ctx.admin ? '' : (tenants.find((t) => t.id === ctx.user.tenantId)?.name || ctx.user.tenantId);
  const policyLabel = cr.policy === 'best-fit' ? 'Best-Fit' : 'First-Fit';
  const estHour = cr.vcpu * params.billing.ratePerVcpuHour + cr.ramGB * params.billing.ratePerGbHour;

  return `
    ${pageHead({
      eyebrow: ctx.admin ? 'Workspace / Provision' : 'Tenant / Provision',
      title: 'Create a virtual machine.',
      sub: 'Pick a size and an OS image. NimbusLab places it on a host using the active policy, or rejects it with the exact reason.',
      actions: `<a class="btn" href="#/vms">${icons.grid}View all VMs</a>`,
    })}

    <div class="create-grid">
      <form class="card card--pad-lg" id="create-form" autocomplete="off" novalidate>
        <div class="form-grid">
          <div class="field">
            <div class="field__label"><label class="label label--ink" for="cr-name">VM name</label><span class="hint">max 60 chars</span></div>
            <input class="input" id="cr-name" name="name" placeholder="e.g. python-lab-01" maxlength="60" required />
          </div>

          <div class="field">
            <div class="field__label"><label class="label label--ink" for="${ctx.admin ? 'cr-tenant' : 'cr-tenant-ro'}">Tenant</label></div>
            ${ctx.admin
              ? `<select class="select" id="cr-tenant" name="tenantId" required>
                   <option value="">Select a tenant…</option>
                   ${tenants.map((t) => `<option value="${esc(t.id)}" ${cr.tenantId === t.id ? 'selected' : ''}>${esc(t.name)} — ${esc(t.dept)}</option>`).join('')}
                 </select>`
              : `<input class="input" id="cr-tenant-ro" value="${esc(tenantName)} (${esc(cr.tenantId)})" disabled />`}
          </div>

          <div class="field">
            <div class="field__label"><span class="label label--ink">vCPU</span><span class="hint">1 – ${limits.maxVcpuPerVm}</span></div>
            <div class="stepper" data-stepper="vcpu">
              <button type="button" data-step="-1" aria-label="Decrease vCPU">−</button>
              <input id="cr-vcpu" type="number" min="${limits.minVcpuPerVm}" max="${limits.maxVcpuPerVm}" step="1" value="${cr.vcpu}" inputmode="numeric" />
              <button type="button" data-step="1" aria-label="Increase vCPU">+</button>
            </div>
          </div>

          <div class="field">
            <div class="field__label"><span class="label label--ink">RAM (GB)</span><span class="hint">1 – ${limits.maxRamPerVm} GB, never overcommitted</span></div>
            <div class="stepper" data-stepper="ramGB">
              <button type="button" data-step="-1" aria-label="Decrease RAM">−</button>
              <input id="cr-ram" type="number" min="${limits.minRamPerVm}" max="${limits.maxRamPerVm}" step="1" value="${cr.ramGB}" inputmode="numeric" />
              <button type="button" data-step="1" aria-label="Increase RAM">+</button>
            </div>
          </div>

          <div class="field span-2">
            <div class="field__label"><span class="label label--ink">OS image</span><span class="hint">${images.length} images in the catalogue</span></div>
            <div class="radio-grid" id="cr-images">
              ${images.map((img) => `
                <label class="radio-card ${cr.image === img.id ? 'is-active' : ''}" data-image="${esc(img.id)}">
                  <input type="radio" name="image" value="${esc(img.id)}" ${cr.image === img.id ? 'checked' : ''} />
                  <span class="radio-card__name">${esc(img.name)}</span>
                  <span class="radio-card__meta">${esc(img.family)} · ${esc(img.tag || '')}</span>
                </label>`).join('')}
            </div>
          </div>
        </div>

        <div class="row row--between row--wrap mt-24" style="gap:16px">
          <div class="mono" id="cr-policy-line" style="font-size:11px;letter-spacing:.06em;color:var(--mid)">
            PLACEMENT POLICY · <b style="color:var(--ink)">${policyLabel.toUpperCase()}</b> · ${cr.vcpu} vCPU + ${cr.ramGB} GB
          </div>
          <button class="btn btn--solid btn--lg" type="submit" id="cr-submit">${icons.bolt}Provision VM</button>
        </div>

        <div id="cr-result" class="result-panel">${cr.result || ''}</div>
      </form>

      <aside class="create-side">
        <div class="ai-box">
          <div class="row row--between">
            <span class="label" style="color:#a3a198">${icons.spark} AI size helper</span>
            <span class="chip chip--ghost" style="border-color:#4a4a46;color:#b9b7ae">optional</span>
          </div>
          <p class="small mt-8" style="color:#c9c7bf">Describe your workload in plain English and let NimbusLab suggest a size and image.</p>
          <div class="field mt-12">
            <textarea class="textarea" id="ai-prompt" maxlength="600" placeholder="e.g. a Linux machine for a Python lab of 40 students"></textarea>
          </div>
          <div class="row row--wrap mt-8 gap-8" id="ai-samples">
            <button type="button" class="btn btn--sm" data-sample="a Linux machine for a Python lab of 40 students" style="border-color:#4a4a46;color:#d9d7cf">Python lab · 40</button>
            <button type="button" class="btn btn--sm" data-sample="a machine learning lab for 25 students using PyTorch" style="border-color:#4a4a46;color:#d9d7cf">ML lab · 25</button>
            <button type="button" class="btn btn--sm" data-sample="a small Windows server for a .NET project with 4 students" style="border-color:#4a4a46;color:#d9d7cf">Windows · 4</button>
          </div>
          <button type="button" class="btn btn--lg btn--block mt-16" id="ai-run" style="background:var(--paper);color:var(--ink);border-color:var(--paper)">${icons.spark}Interpret request</button>
          <div id="ai-out">${cr.ai || ''}</div>
          <p class="hint mt-12">${m.aiEnabled ? 'Using your Hugging Face model with a built-in parser as fallback.' : 'Runs on a transparent built-in parser. Set HF_TOKEN on the API to use a free Hugging Face model.'}</p>
        </div>

        <div class="card">
          <div class="row row--between mb-12"><span class="label label--ink">Spec summary</span><span class="chip chip--ghost" id="cr-policy-chip">${policyLabel}</span></div>
          <div class="spec-preview" id="cr-summary">${summaryHTML(ctx, tenantName)}</div>
          <p class="hint mt-12">Billing starts only while the VM is <b>Running</b>, at ₹${params.billing.ratePerVcpuHour}/vCPU-hour + ₹${params.billing.ratePerGbHour}/GB-hour.</p>
        </div>

        ${ctx.admin ? `
        <div class="card">
          <div class="row row--between mb-8"><span class="label label--ink">Live capacity</span><span class="label">POLICY · ${policyLabel.toUpperCase()}</span></div>
          <div class="capacity-list" id="cr-capacity">${capacityHTML()}</div>
          <p class="hint mt-12">Best-Fit picks the host that will be left tightest after placement. First-Fit picks the lowest-numbered host that fits.</p>
        </div>` : ''}
      </aside>
    </div>

    ${siteFoot()}`;
}

function summaryHTML(ctx, tenantName) {
  const m = ctx.meta;
  const nameInput = $('#cr-name');
  const name = nameInput ? nameInput.value.trim() : '';
  const tenant = cr.tenantId ? `${tenantName || m.tenants.find((t) => t.id === cr.tenantId)?.name || ''} (${cr.tenantId})` : '—';
  const estHour = cr.vcpu * m.params.billing.ratePerVcpuHour + cr.ramGB * m.params.billing.ratePerGbHour;
  const img = m.images.find((i) => i.id === cr.image);
  return `
    <div class="spec-preview__row"><span class="muted">Name</span><b>${esc(name || '—')}</b></div>
    <div class="spec-preview__row"><span class="muted">Tenant</span><b>${esc(tenant)}</b></div>
    <div class="spec-preview__row"><span class="muted">vCPU</span><b>${cr.vcpu} vCPU</b></div>
    <div class="spec-preview__row"><span class="muted">RAM</span><b>${cr.ramGB} GB</b></div>
    <div class="spec-preview__row"><span class="muted">Image</span><b>${esc(img ? img.name : cr.image)}</b></div>
    <div class="spec-preview__row"><span class="muted">Cost while running</span><b>${money(estHour)} / hr</b></div>`;
}

function capacityHTML() {
  if (!cr.hosts) return '';
  return cr.hosts.map((h) => `
    <div class="capacity-row">
      <span class="name">${esc(h.id)}</span>
      <div class="bar bar--flex"><div class="bar__fill" data-pct="${h.usagePct.vcpu}"></div></div>
      <span class="val">${fmt(h.free.vcpu, 0)}c · ${fmt(h.free.ramGB, 1)}G free</span>
    </div>`).join('');
}

function refreshSummary(root, ctx, m) {
  const el = $('#cr-summary', root);
  if (!el) return;
  const tenantName = ctx.admin ? '' : (m.tenants.find((t) => t.id === ctx.user.tenantId)?.name || ctx.user.tenantId);
  el.innerHTML = summaryHTML(ctx, tenantName);
  const line = $('#cr-policy-line', root);
  if (line) {
    const policyLabel = cr.policy === 'best-fit' ? 'Best-Fit' : 'First-Fit';
    line.innerHTML = `PLACEMENT POLICY · <b style="color:var(--ink)">${policyLabel.toUpperCase()}</b> · ${cr.vcpu} vCPU + ${cr.ramGB} GB`;
  }
}

function bindCreate(root, ctx, m) {
  const form = $('#create-form', root);
  const nameInput = $('#cr-name', root);
  const vcpuInput = $('#cr-vcpu', root);
  const ramInput = $('#cr-ram', root);

  const sync = (changed) => {
    if (changed === 'vcpu' || changed === 'ram') {
      let v = Math.round(Number(vcpuInput.value));
      if (!Number.isFinite(v)) v = 1;
      v = Math.max(m.limits.minVcpuPerVm, Math.min(m.limits.maxVcpuPerVm, v));
      vcpuInput.value = v; cr.vcpu = v;
      let r = Math.round(Number(ramInput.value));
      if (!Number.isFinite(r)) r = 1;
      r = Math.max(m.limits.minRamPerVm, Math.min(m.limits.maxRamPerVm, r));
      ramInput.value = r; cr.ramGB = r;
    }
    refreshSummary(root, ctx, m);
  };

  nameInput.addEventListener('input', () => refreshSummary(root, ctx, m));
  vcpuInput.addEventListener('input', () => { cr.vcpu = Math.max(1, Math.min(m.limits.maxVcpuPerVm, Math.round(Number(vcpuInput.value) || 1))); refreshSummary(root, ctx, m); });
  ramInput.addEventListener('input', () => { cr.ramGB = Math.max(1, Math.min(m.limits.maxRamPerVm, Math.round(Number(ramInput.value) || 1))); refreshSummary(root, ctx, m); });
  vcpuInput.addEventListener('blur', () => sync('vcpu'));
  ramInput.addEventListener('blur', () => sync('ram'));
  $$('[data-stepper] button', root).forEach((b) => b.addEventListener('click', () => {
    const which = b.closest('[data-stepper]').dataset.stepper;
    const input = which === 'vcpu' ? vcpuInput : ramInput;
    input.value = Number(input.value) + Number(b.dataset.step);
    sync(which);
  }));

  $$('#cr-images input[type=radio]', root).forEach((r) => r.addEventListener('change', () => {
    cr.image = r.value;
    $$('#cr-images .radio-card', root).forEach((c) => c.classList.toggle('is-active', c.dataset.image === cr.image));
    refreshSummary(root, ctx, m);
  }));

  const tenantSel = $('#cr-tenant', root);
  if (tenantSel) tenantSel.addEventListener('change', () => { cr.tenantId = tenantSel.value; refreshSummary(root, ctx, m); });

  // ---- AI helper
  const aiInput = $('#ai-prompt', root);
  const aiOut = $('#ai-out', root);
  $$('#ai-samples button', root).forEach((b) => b.addEventListener('click', () => { aiInput.value = b.dataset.sample; aiInput.focus(); }));
  const runAi = async () => {
    const prompt = aiInput.value.trim();
    if (!prompt) { toast('Describe your workload first — e.g. "a Python lab of 40 students".', 'error', 'AI helper'); aiInput.focus(); return; }
    const btn = $('#ai-run', root);
    btn.classList.add('is-loading');
    try {
      const res = await api.post('/api/ai/interpret', { prompt });
      cr.vcpu = res.vcpu; cr.ramGB = res.ramGB; cr.image = res.image;
      vcpuInput.value = res.vcpu; ramInput.value = res.ramGB;
      if (!nameInput.value.trim() && res.name) nameInput.value = res.name;
      $$('#cr-images input[type=radio]', root).forEach((r) => { r.checked = r.value === res.image; });
      $$('#cr-images .radio-card', root).forEach((c) => c.classList.toggle('is-active', c.dataset.image === res.image));
      cr.ai = `
        <div class="ai-result">
          <div class="label" style="color:#a3a198">Suggested · applied to form</div>
          <div class="ai-result__spec mt-8">${res.vcpu} vCPU <span>·</span> ${res.ramGB} GB <span>·</span> ${esc(res.imageName)}</div>
          <p class="small mt-8" style="color:#c9c7bf">${esc(res.rationale)}</p>
          <div class="mono mt-12" style="font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#7c7a72">Source: ${esc(res.source)}${res.model ? ` · ${esc(res.model)}` : ''}</div>
        </div>`;
      aiOut.innerHTML = cr.ai;
      refreshSummary(root, ctx, m);
    } catch (err) {
      toast(err.message || 'Could not interpret that request', 'error', 'AI helper');
    } finally {
      btn.classList.remove('is-loading');
    }
  };
  $('#ai-run', root).addEventListener('click', runAi);
  aiInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runAi(); } });

  // ---- Submit
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const resultEl = $('#cr-result', root);
    const btn = $('#cr-submit', root);
    const name = nameInput.value.trim();
    const tenantId = ctx.admin ? (tenantSel ? tenantSel.value : '') : ctx.user.tenantId;
    const fail = (title, message, detail = '') => {
      cr.result = `
        <div class="banner banner--error">
          <span class="banner__mark">!</span>
          <div>
            <div class="banner__title">${esc(title)}</div>
            <div class="banner__body" style="font-size:15px;font-weight:700;margin-top:5px">${esc(message)}</div>
            ${detail ? `<div class="banner__body muted" style="margin-top:4px;font-weight:400">${esc(detail)}</div>` : ''}
          </div>
        </div>`;
      resultEl.innerHTML = cr.result;
      toast(message, 'error', title);
    };

    if (!name) { fail('Missing name', 'Please give the VM a name.'); nameInput.focus(); return; }
    if (ctx.admin && !tenantId) { fail('Missing tenant', 'Select the tenant that will own this VM.'); if (tenantSel) tenantSel.focus(); return; }

    btn.classList.add('is-loading');
    try {
      const body = { name, vcpu: cr.vcpu, ramGB: cr.ramGB, image: cr.image };
      if (ctx.admin) body.tenantId = tenantId;
      const res = await api.post('/api/vms', body);
      cr.result = `
        <div class="banner banner--dark">
          <span class="banner__mark">✓</span>
          <div class="grow">
            <div class="banner__title">VM provisioned · Running</div>
            <div class="banner__body" style="margin-top:6px">
              <b>${esc(res.vm.name)}</b> (${vmSpec(res.vm)}) was placed on <b>${esc(res.hostId)}</b> by <b>${res.policy === 'best-fit' ? 'Best-Fit' : 'First-Fit'}</b>.
              Billing has started for ${esc(res.vm.tenantId)}.
            </div>
            <div class="row row--wrap mt-12">
              <a class="btn btn--sm" href="#/vms" style="border-color:var(--paper);color:var(--paper)">View in VMs ${icons.arrow}</a>
              <button type="button" class="btn btn--sm" id="cr-again" style="border-color:var(--paper);color:var(--paper)">Provision another</button>
            </div>
          </div>
        </div>`;
      resultEl.innerHTML = cr.result;
      toast(`${res.vm.name} is running on ${res.hostId}`, 'ok', 'Provisioned');
      nameInput.value = '';
      $('#cr-again', root)?.addEventListener('click', () => { cr.result = ''; resultEl.innerHTML = ''; nameInput.focus(); refreshSummary(root, ctx, m); });
      refreshSummary(root, ctx, m);

      if (ctx.admin) {
        const d = await api.get('/api/hosts');
        cr.hosts = d.hosts; cr.policy = d.placementPolicy;
        const cap = $('#cr-capacity', root);
        if (cap) { cap.innerHTML = capacityHTML(); animateBars(cap); }
      }
    } catch (err) {
      if (err.status === 409) {
        fail('Placement rejected', err.message, err.data?.detail || (err.data?.policy ? `Policy in use: ${err.data.policy === 'best-fit' ? 'Best-Fit' : 'First-Fit'}` : ''));
      } else if (err.status === 400 && err.data?.error) {
        fail('Invalid request', err.message);
      } else {
        fail('Request failed', err.message || 'Something went wrong');
      }
    } finally {
      btn.classList.remove('is-loading');
    }
  });
}

/* ==========================================================================
   EVENTS
   ========================================================================== */
const evFilter = { type: '' };
const EVENT_TYPES = ['vm.create', 'vm.start', 'vm.stop', 'vm.terminate', 'vm.migrate', 'vm.create.rejected', 'vm.start.rejected', 'settings.policy_changed', 'host.power_on', 'host.power_off', 'autoscale.group_created', 'autoscale.scale_up', 'autoscale.scale_up_rejected', 'autoscale.scale_down', 'autoscale.group_deleted'];

export const eventsView = {
  autoRefresh: true,
  async render(root, ctx) {
    const q = ctx.admin && evFilter.type ? `&type=${encodeURIComponent(evFilter.type)}` : '';
    const data = await api.get(`/api/events?limit=200${q}`);
    const events = data.events;
    const hostPath = (e) => (e.fromHostId && e.toHostId ? `${e.fromHostId} → ${e.toHostId}` : (e.toHostId || e.hostId || '—'));

    root.innerHTML = `
      ${pageHead({
        eyebrow: ctx.admin ? 'Workspace / Event log' : 'Tenant / Activity',
        title: 'Event log.',
        sub: 'Every lifecycle change is appended here. Bills are rebuilt from these Running periods — never from time since creation.',
        actions: `<button class="btn" id="ev-refresh">${icons.refresh}Refresh</button>`,
      })}

      <div class="row row--between row--wrap mb-16">
        ${ctx.admin ? `
        <div class="event-filters">
          <label class="label" for="ev-type">Type</label>
          <select class="select" id="ev-type">
            <option value="">All events · ${events.length}</option>
            ${EVENT_TYPES.map((t) => `<option value="${t}" ${evFilter.type === t ? 'selected' : ''}>${t} · ${events.filter((e) => e.type === t).length}</option>`).join('')}
          </select>
        </div>` : '<span class="label">Scoped to your tenant</span>'}
        <span class="label">${events.length} event${events.length === 1 ? '' : 's'} shown</span>
      </div>

      ${events.length ? `
      <div class="table-wrap">
        <table class="table table--compact">
          <thead><tr><th>Time</th><th>Type</th><th>Message</th><th>Actor</th><th>Tenant</th><th>Host</th></tr></thead>
          <tbody>
            ${events.map((e, i) => `
              <tr style="--i:${Math.min(i, 30)}">
                <td class="mono small" title="${esc(timeAgo(e.ts))}" style="white-space:nowrap">${esc(fmtDateTime(e.ts))}</td>
                <td><span class="event-type ${eventTypeClass(e.type)}">${esc(e.type)}</span></td>
                <td>${esc(e.message || '—')}</td>
                <td class="mono small">${esc(e.actor?.username || 'system')}</td>
                <td class="mono small">${esc(e.tenantId || '—')}</td>
                <td class="mono small">${esc(hostPath(e))}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>` : `
      <div class="empty"><div class="empty__title">No events${evFilter.type ? ' of this type' : ''}</div><div class="empty__text">Try another filter or wait for activity.</div></div>`}

      ${siteFoot()}`;

    $('#ev-refresh', root).addEventListener('click', () => ctx.refresh());
    const sel = $('#ev-type', root);
    if (sel) sel.addEventListener('change', () => { evFilter.type = sel.value; ctx.refresh(); });
  },
};

function siteFoot() {
  return `
    <footer class="site-foot">
      <span>NimbusLab · Mini IaaS Console</span>
      <span>4 hosts × 16 cores / 32 GB · 1.5× CPU overcommit · Best-Fit default</span>
      <span>₹3 / vCPU-h + ₹0.50 / GB-h</span>
    </footer>`;
}
