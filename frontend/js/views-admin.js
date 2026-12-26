/* NimbusLab — admin views: hosts, tenants & bills, optimise (consolidation, autoscale, heatmap). */
import { api } from './api.js';
import { esc, fmt, money, icons, imageName, fmtTime, timeAgo, fmtDateTime, toast, $, $$, animateBars, confirmDialog } from './util.js';
import { pageHead, sectionHead, kpi, hostCard, vmSpec, hydrate } from './components.js';
import { setVmTenantFilter } from './views-shared.js';

/* ==========================================================================
   BILL RENDERER (shared with the tenant "My bill" view)
   ========================================================================== */
export function renderBillHTML(bill) {
  const total = bill.totalExact || 0;
  const cpuShare = total > 0 ? (bill.usage.cpuCost / total) * 100 : 0;
  const ramShare = total > 0 ? (bill.usage.ramCost / total) * 100 : 0;
  const vms = bill.vms || [];

  return `
    <div class="bill-top">
      <div class="bill-total">
        <div>
          <span class="label">Total due · ${esc(bill.tenant.name)}</span>
          <div class="bill-total__value mt-12"><span class="cur">${esc(bill.symbol)}</span>${money(total, '').replace(/^₹/, '')}</div>
        </div>
        <div class="bill-total__meta">
          <div>AS OF<b>${esc(fmtTime(bill.generatedAt))} local</b></div>
          <div>vCPU-HOURS<b>${fmt(bill.usage.vcpuHours, 4)}</b></div>
          <div>GB-HOURS<b>${fmt(bill.usage.gbHours, 4)}</b></div>
        </div>
      </div>
      <div class="bill-split">
        <div class="bill-line">
          <div class="bill-line__top"><span>CPU time <span class="muted">× ${esc(bill.symbol)}${bill.rates.perVcpuHour} / vCPU-hour</span></span><b>${money(bill.usage.cpuCost, bill.symbol)}</b></div>
          <div class="bar bar--sm"><div class="bar__fill" data-pct="${cpuShare}"></div></div>
          <div class="bill-formula">${fmt(bill.usage.vcpuHours, 4)} vCPU-h × ${esc(bill.symbol)}${bill.rates.perVcpuHour}</div>
        </div>
        <div class="bill-line">
          <div class="bill-line__top"><span>RAM time <span class="muted">× ${esc(bill.symbol)}${bill.rates.perGbHour} / GB-hour</span></span><b>${money(bill.usage.ramCost, bill.symbol)}</b></div>
          <div class="bar bar--sm"><div class="bar__fill" data-pct="${ramShare}"></div></div>
          <div class="bill-formula">${fmt(bill.usage.gbHours, 4)} GB-h × ${esc(bill.symbol)}${bill.rates.perGbHour}</div>
        </div>
        <div class="bill-note"><b>Method:</b> ${esc(bill.method)}. Open periods are priced up to ${esc(fmtTime(bill.generatedAt))}. Metrics refresh automatically.</div>
      </div>
    </div>

    ${vms.length ? vms.map((g) => `
      <div class="vm-bill">
        <div class="vm-bill__head">
          <div>
            <div class="vm-bill__name">${esc(g.vmName)}</div>
            <div class="vm-bill__spec">${g.vcpu} vCPU · ${fmt(g.ramGB, 1)} GB RAM · ${g.periods.length} Running period${g.periods.length === 1 ? '' : 's'} · ${fmt(g.totalSeconds / 3600, 4)} h total</div>
          </div>
          <div class="row">
            ${g.periods.some((p) => p.ongoing) ? '<span class="period-on"><span class="dot"></span>running now</span>' : '<span class="chip chip--term">closed</span>'}
            <span class="vm-bill__total">${money(g.totalCost, bill.symbol)}</span>
          </div>
        </div>
        <div class="table-wrap">
          <table class="table table--compact">
            <thead><tr><th>Running period start</th><th>End</th><th>Duration</th><th>vCPU-h</th><th>GB-h</th><th>Cost</th><th>Status</th></tr></thead>
            <tbody>
              ${g.periods.map((p) => `
                <tr>
                  <td class="mono small">${esc(fmtDateTime(p.start))}</td>
                  <td class="mono small">${p.ongoing ? '<span style="color:var(--alert)">still running</span>' : esc(fmtDateTime(p.end))}</td>
                  <td class="mono small tnum">${Math.round(p.seconds)}s <span class="muted">· ${fmt(p.hours, 4)} h</span></td>
                  <td class="mono small tnum">${fmt(p.vcpuHours, 4)}</td>
                  <td class="mono small tnum">${fmt(p.gbHours, 4)}</td>
                  <td class="mono small tnum strong">${money(p.cost, bill.symbol)}</td>
                  <td>${p.ongoing ? '<span class="period-on"><span class="dot"></span>ongoing</span>' : '<span class="chip chip--ghost">closed</span>'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`).join('') : `
      <div class="empty mt-16">
        <div class="empty__title">No Running periods yet</div>
        <div class="empty__text">Bills only start when a VM is Running. Create or start a VM and this breakdown will fill in.</div>
      </div>`}`;
}

/* ==========================================================================
   HOSTS (admin)
   ========================================================================== */
export const hostsView = {
  autoRefresh: true,
  async render(root, ctx) {
    const data = await api.get('/api/hosts');
    const { hosts, placementPolicy, energy, params } = data;
    const totalVcpu = hosts.reduce((s, h) => s + h.virtual.vcpu, 0);
    const usedVcpu = hosts.reduce((s, h) => s + h.used.vcpu, 0);
    const totalRam = hosts.reduce((s, h) => s + h.virtual.ramGB, 0);
    const usedRam = hosts.reduce((s, h) => s + h.used.ramGB, 0);
    const best = placementPolicy === 'best-fit';

    root.innerHTML = `
      ${pageHead({
        eyebrow: 'Workspace / Hosts',
        title: 'The physical pool.',
        sub: `${params.hostCount} hosts × ${params.hostCores} physical cores / ${params.hostRamGB} GB RAM. With ${fmt(params.cpuOvercommit, 2)}× CPU overcommit each host offers <b>${params.vcpuPerHost} vCPU</b>; RAM is never overcommitted.`,
        actions: `<button class="btn" id="hosts-refresh">${icons.refresh}Refresh</button>`,
      })}

      <div class="kpi-grid mb-24">
        ${kpi({ label: 'vCPU allocated', value: usedVcpu, suffix: ` / ${totalVcpu}`, note: `${totalVcpu ? Math.round((usedVcpu / totalVcpu) * 100) : 0}% of the virtual pool`, icon: icons.cpu })}
        ${kpi({ label: 'vCPU free', value: totalVcpu - usedVcpu, note: 'placement needs free vCPU + free RAM', icon: icons.grid })}
        ${kpi({ label: 'RAM allocated', value: usedRam, decimals: usedRam % 1 ? 1 : 0, suffix: ` / ${totalRam} GB`, note: 'hard limit per host: 32 GB', icon: icons.sliders })}
        ${kpi({ label: 'RAM free', value: totalRam - usedRam, decimals: (totalRam - usedRam) % 1 ? 1 : 0, suffix: ' GB', note: `${fmt(energy.kwSavedNow, 2)} kW saved across ${energy.hostsOff} off host(s)`, icon: icons.bolt })}
      </div>

      <div class="card mb-24">
        <div class="row row--between row--wrap" style="gap:18px">
          <div style="max-width:62ch">
            <div class="label label--ink">Placement policy</div>
            <div class="row row--wrap mt-8" style="gap:10px">
              <b style="font-size:18px;letter-spacing:-.02em">${best ? 'Best-Fit' : 'First-Fit'}</b>
              <span class="chip chip--ghost">active</span>
            </div>
            <p class="small muted mt-8">${best
              ? 'Best-Fit places a new VM on the host that will have the least room left after placement, keeping large gaps open on other hosts.'
              : 'First-Fit walks host-1 → host-4 and places the VM on the first host with enough free vCPU and RAM.'}
              Applies to new VMs and auto-migration on restart; existing VMs are untouched.</p>
          </div>
          <div class="policy-box">
            <div class="segment" id="policy-seg" role="group" aria-label="Placement policy">
              <button type="button" data-policy="best-fit" class="${best ? 'is-active' : ''}">Best-Fit</button>
              <button type="button" data-policy="first-fit" class="${!best ? 'is-active' : ''}">First-Fit</button>
            </div>
          </div>
        </div>
      </div>

      ${sectionHead({ idx: '01', title: 'Host dashboard', note: 'Physical capacity, virtual capacity after overcommit, live used and free resources. Use <b>Move</b> to live-migrate a running VM.' })}
      <div class="host-grid">
        ${hosts.map((h, i) => hostCard(h, { migrate: true, index: i })).join('')}
      </div>

      <div class="banner banner--info mt-24">
        <span class="banner__mark">i</span>
        <div>
          <div class="banner__title">Rules the engine enforces</div>
          <div class="banner__body muted small">
            Virtual capacity = ${params.hostCores} cores × ${fmt(params.cpuOvercommit, 2)} = ${params.vcpuPerHost} vCPU per host. A Stopped VM releases its CPU and RAM but keeps its host slot.
            A live migration is accepted only if the target host is powered on (or wakeable) and has room for the VM's full vCPU and RAM.
          </div>
        </div>
      </div>

      ${siteFoot()}`;

    hydrate(root);
    $('#hosts-refresh', root).addEventListener('click', () => ctx.refresh());
    $$('#policy-seg button', root).forEach((b) => b.addEventListener('click', async () => {
      if (b.classList.contains('is-active')) return;
      try {
        const res = await api.patch('/api/settings', { placementPolicy: b.dataset.policy });
        toast(`Placement policy is now ${res.placementPolicy === 'best-fit' ? 'Best-Fit' : 'First-Fit'}.`, 'ok', 'Policy updated');
        ctx.refresh();
      } catch (err) { toast(err.message, 'error', 'Policy'); }
    }));
    $$('[data-migrate]', root).forEach((b) => b.addEventListener('click', () => {
      const card = b.closest('[data-host]');
      const host = hosts.find((h) => h.id === card?.dataset.host);
      const vm = host?.vms.find((v) => v.id === b.dataset.migrate);
      if (vm) ctx.openMigrate({ _id: vm.id, name: vm.name, tenantId: vm.tenantId, vcpu: vm.vcpu, ramGB: vm.ramGB, state: vm.state, hostId: host.id });
    }));
  },
};

/* ==========================================================================
   TENANTS & BILLS (admin)
   ========================================================================== */
let openBillFor = null;

export const tenantsView = {
  autoRefresh: true,
  async render(root, ctx) {
    const [data, bill] = await Promise.all([
      api.get('/api/tenants'),
      openBillFor ? api.get(`/api/tenants/${encodeURIComponent(openBillFor)}/bill`) : Promise.resolve(null),
    ]);
    const tenants = data.tenants;
    const maxTotal = Math.max(1, ...tenants.map((t) => t.billTotal));
    const grand = tenants.reduce((s, t) => s + t.billTotal, 0);

    root.innerHTML = `
      ${pageHead({
        eyebrow: 'Workspace / Tenants',
        title: 'Tenants & metering.',
        sub: 'Each tenant is isolated: they only ever see their own VMs, events and bill. Every amount below is recomputed from the event log on request.',
        actions: `<button class="btn" id="tn-refresh">${icons.refresh}Refresh</button>`,
      })}

      <div class="table-wrap tenants-table">
        <table class="table">
          <thead><tr><th>Tenant</th><th>Department</th><th>Active VMs</th><th>vCPU-h</th><th>GB-h</th><th>Bill so far</th><th class="right">Actions</th></tr></thead>
          <tbody>
            ${tenants.map((t, i) => `
              <tr style="--i:${i}">
                <td><div class="cell-strong">${esc(t.name)}</div><div class="cell-sub">${esc(t.id)}</div></td>
                <td class="small">${esc(t.dept)}</td>
                <td class="mono small tnum">${t.activeVms}</td>
                <td class="mono small tnum">${fmt(t.vcpuHours, 3)}</td>
                <td class="mono small tnum">${fmt(t.gbHours, 3)}</td>
                <td>
                  <div class="mono strong tnum">${money(t.billTotal, data.symbol)}</div>
                  <div class="bar bar--sm bill-bar mt-8" style="margin-top:6px"><div class="bar__fill" data-pct="${(t.billTotal / maxTotal) * 100}"></div></div>
                </td>
                <td>
                  <div class="actions">
                    <a class="btn btn--sm" href="#/vms" data-tenant-link="${esc(t.id)}">VMs</a>
                    <button class="btn btn--sm ${openBillFor === t.id ? 'btn--solid' : ''}" data-bill="${esc(t.id)}">${openBillFor === t.id ? 'Hide bill' : 'View bill'}</button>
                  </div>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>

      <div class="row row--between row--wrap mt-12">
        <span class="hint">Rates: ${esc(data.symbol)}${ctx.meta.params.billing.ratePerVcpuHour}/vCPU-hour + ${esc(data.symbol)}${ctx.meta.params.billing.ratePerGbHour}/GB-hour, prorated per second from Running periods.</span>
        <span class="label">Total across tenants · <b style="color:var(--ink)">${money(grand, data.symbol)}</b></span>
      </div>

      ${bill ? `
        <div id="tenant-bill" class="mt-32" style="animation:pageIn .32s var(--ease) both">
          ${sectionHead({
            idx: 'BILL', title: `${bill.tenant.name} — running-period statement`,
            note: `Generated ${esc(fmtDateTime(bill.generatedAt))} · ${bill.vms.length} VM${bill.vms.length === 1 ? '' : 's'} with Running time`,
            right: `<button class="btn btn--sm" id="bill-close">${icons.x}Close bill</button>`,
          })}
          ${renderBillHTML(bill)}
        </div>` : '<p class="hint mt-24">Select <b>View bill</b> on a tenant to open their itemised statement, computed from each VM\'s Running periods.</p>'}

      ${siteFoot()}`;

    hydrate(root);
    $('#tn-refresh', root).addEventListener('click', () => ctx.refresh());
    $$('[data-bill]', root).forEach((b) => b.addEventListener('click', () => {
      openBillFor = openBillFor === b.dataset.bill ? null : b.dataset.bill;
      ctx.refresh();
    }));
    $('#bill-close', root)?.addEventListener('click', () => { openBillFor = null; ctx.refresh(); });
    $$('[data-tenant-link]', root).forEach((a) => a.addEventListener('click', () => {
      // jump to the VMs view pre-filtered to this tenant
      setVmTenantFilter(a.dataset.tenantLink);
    }));
  },
};

/* ==========================================================================
   OPTIMISE (admin) — consolidation, auto-scaling, heatmap
   ========================================================================== */
const opt = { lastCon: null, hm: { bucketMinutes: 30, metric: 'cpu' } };

export const optimiseView = {
  autoRefresh: false,
  async render(root, ctx) {
    const [energy, groupsData, hm] = await Promise.all([
      api.get('/api/energy'),
      api.get('/api/autoscale/groups'),
      api.get(`/api/heatmap?bucketMinutes=${opt.hm.bucketMinutes}&hours=24`),
    ]);
    const groups = groupsData.groups;
    const colStep = Math.max(1, Math.ceil(hm.columns.length / 8));
    const metric = opt.hm.metric;

    const heatHTML = `
      <div class="heatmap">
        <div class="heatmap__scroll">
          <div class="hm-cols" style="grid-template-columns:58px minmax(0,1fr)">
            <span></span>
            <div class="hm-cols__labels" style="grid-template-columns:repeat(${hm.columns.length}, minmax(0,1fr))">
              ${hm.columns.map((c, i) => `<span class="hm-cols__label">${i % colStep === 0 ? esc(c.label) : ''}</span>`).join('')}
            </div>
          </div>
          ${hm.hosts.map((h) => `
            <div class="hm-grid">
              <span class="hm-rowlabel">${esc(h.hostId.toUpperCase())}</span>
              <div class="hm-cells" style="grid-template-columns:repeat(${hm.columns.length}, minmax(0,1fr))">
                ${h.cells.map((c, i) => {
                  const label = `${h.hostId} · ${hm.columns[i].label} UTC`;
                  if (!c) return `<div class="hm-cell" title="${esc(label)} · no sample"></div>`;
                  const pct = metric === 'cpu' ? c.cpu : c.ram;
                  const opacity = Math.max(0.1, Math.min(1, 0.1 + (pct / 100) * 0.9));
                  return `<div class="hm-cell has-data" style="opacity:${opacity.toFixed(2)}" title="${esc(label)} · CPU ${c.cpu}% · RAM ${c.ram}%"></div>`;
                }).join('')}
              </div>
            </div>`).join('')}
        </div>
        <div class="hm-legend">
          <span>LESS</span>
          <div class="hm-legend__scale">${[0.1, 0.3, 0.5, 0.75, 1].map((o) => `<span class="hm-legend__sw" style="opacity:${o}"></span>`).join('')}</div>
          <span>MORE</span>
          <span style="margin-left:auto">${hm.sampleCount} samples · ${hm.bucketMinutes}-min buckets · last ${hm.hours}h · ${metric.toUpperCase()} %</span>
        </div>
      </div>`;

    root.innerHTML = `
      ${pageHead({
        eyebrow: 'Workspace / Optimise',
        title: 'Squeeze the pool.',
        sub: 'Consolidate VMs onto fewer hosts and power the rest down, let an auto-scaling group follow load, and read host utilisation over time.',
        actions: `<button class="btn" id="opt-refresh">${icons.refresh}Refresh</button>`,
      })}

      <div class="energy-grid mb-24">
        <div class="energy-stat"><span class="label">Hosts on</span><b data-count="${energy.hostsOn}">0</b></div>
        <div class="energy-stat"><span class="label">Hosts powered off</span><b data-count="${energy.hostsOff}">0</b></div>
        <div class="energy-stat"><span class="label">Power saved now</span><b data-count="${energy.kwSavedNow}" data-decimals="2">0<small>kW</small></b></div>
        <div class="energy-stat"><span class="label">Energy saved</span><b data-count="${energy.kwhSaved}" data-decimals="3">0<small>kWh</small></b></div>
      </div>

      <div class="opt-grid">
        <div class="card consolidate-panel">
          <div class="row row--between row--wrap">
            <div>
              <span class="label label--ink">${icons.bolt} Consolidation</span>
              <h2 class="section-title mt-8">Pack VMs. Power hosts down.</h2>
              <p class="small muted mt-8">First-Fit-Decreasing packs every Running VM into the lowest-numbered hosts that fit. Stopped VMs are parked on the least-loaded active host, empty hosts are powered off, and each host off saves ${energy.hostIdleWatts} W.</p>
            </div>
          </div>
          <div class="big-action">
            <button class="btn btn--solid btn--lg" id="con-btn">${icons.bolt}Consolidate &amp; power down</button>
            <span class="hint">Safe to run repeatedly — already-packed VMs stay put.</span>
          </div>
          <div id="con-result">${opt.lastCon ? renderConResult(opt.lastCon) : ''}</div>
        </div>

        <div class="card">
          <div class="row row--between mb-12">
            <div>
              <span class="label label--ink">${icons.chart} Host utilisation heatmap</span>
              <p class="small muted mt-4">Each cell is one time bucket, darker means busier.</p>
            </div>
            <div class="row row--wrap gap-8">
              <div class="segment" id="hm-metric">
                <button type="button" data-metric="cpu" class="${metric === 'cpu' ? 'is-active' : ''}">CPU</button>
                <button type="button" data-metric="ram" class="${metric === 'ram' ? 'is-active' : ''}">RAM</button>
              </div>
              <select class="select" id="hm-bucket" style="width:auto;padding:7px 30px 7px 10px;font-family:var(--font-mono);font-size:11px" aria-label="Bucket size">
                ${[15, 30, 60].map((b) => `<option value="${b}" ${hm.bucketMinutes === b ? 'selected' : ''}>${b}-min buckets</option>`).join('')}
              </select>
            </div>
          </div>
          ${heatHTML}
        </div>
      </div>

      ${sectionHead({ idx: '02', title: 'Auto-scaling groups', note: 'When a group\'s average CPU passes its threshold, a new VM is added from the template. Below threshold − band, the newest auto-created VM is terminated.' })}
      <div id="groups">
        ${groups.length ? groups.map((g) => renderGroup(g, ctx)).join('') : '<div class="empty"><div class="empty__title">No auto-scaling groups yet</div><div class="empty__text">Create one below and drive its simulated CPU load to watch it scale.</div></div>'}
      </div>

      <details class="new-group" ${groups.length ? '' : 'open'}>
        <summary>${icons.plus} New auto-scaling group</summary>
        <form id="group-form" class="mt-16" autocomplete="off">
          <div class="form-grid" style="grid-template-columns:repeat(auto-fit, minmax(150px, 1fr))">
            <div class="field"><label class="label label--ink" for="g-name">Group name</label><input class="input" id="g-name" placeholder="web-tier" maxlength="30" required /></div>
            <div class="field"><label class="label label--ink" for="g-tenant">Tenant</label>
              <select class="select" id="g-tenant" required>${ctx.meta.tenants.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select>
            </div>
            <div class="field"><label class="label label--ink" for="g-image">OS image</label>
              <select class="select" id="g-image">${ctx.meta.images.map((i) => `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('')}</select>
            </div>
            <div class="field"><label class="label label--ink" for="g-vcpu">vCPU / VM</label><input class="input input--mono" id="g-vcpu" type="number" min="1" max="24" value="2" /></div>
            <div class="field"><label class="label label--ink" for="g-ram">RAM GB / VM</label><input class="input input--mono" id="g-ram" type="number" min="1" max="32" value="4" /></div>
            <div class="field"><label class="label label--ink" for="g-min">Min count</label><input class="input input--mono" id="g-min" type="number" min="0" max="12" value="1" /></div>
            <div class="field"><label class="label label--ink" for="g-max">Max count</label><input class="input input--mono" id="g-max" type="number" min="1" max="12" value="3" /></div>
            <div class="field"><label class="label label--ink" for="g-thr">Scale-up threshold %</label><input class="input input--mono" id="g-thr" type="number" min="1" max="100" value="70" /></div>
          </div>
          <div class="row row--between row--wrap mt-16">
            <span class="hint">Starts with <b>min count</b> VMs, then follows simulated load. Scale-down happens 10 points below the threshold.</span>
            <button class="btn btn--solid" type="submit" id="g-submit">${icons.plus}Create group</button>
          </div>
        </form>
      </details>

      ${siteFoot()}`;

    hydrate(root);
    bindOptimise(root, ctx, groups);
  },
};

function renderConResult(r) {
  const e = r.energy;
  return `
    <div class="consolidate-result">
      <div class="banner banner--dark">
        <span class="banner__mark">✓</span>
        <div class="grow">
          <div class="banner__title">Consolidated · ${r.hostsBefore} → ${r.hostsAfter} active host${r.hostsAfter === 1 ? '' : 's'}</div>
          <div class="banner__body" style="margin-top:5px">
            ${r.moved} VM${r.moved === 1 ? '' : 's'} moved · ${r.poweredOff.length ? `powered off ${esc(r.poweredOff.join(', '))}` : 'no host left empty'} ·
            <b>${fmt(e.kwSavedNow, 2)} kW</b> saved now, ${fmt(e.kwhSaved, 3)} kWh so far
          </div>
        </div>
      </div>
      ${r.moves.length ? `<div class="con-moves">${r.moves.map((m) => `<div class="con-move"><span><b>${esc(m.name)}</b> <span class="muted">(${esc(m.state)})</span></span><code>${esc(m.from)} → ${esc(m.to)}</code></div>`).join('')}</div>` : '<p class="hint mt-12">Every VM was already on the optimal host — nothing to move.</p>'}
      ${r.poweredOff.length ? `<div class="con-paths">${r.poweredOff.map((h) => `<span class="chip chip--term">${esc(h)} · OFF</span>`).join('')}</div>` : ''}
    </div>`;
}

function renderGroup(g, ctx) {
  const load = Number(g.currentLoad);
  const scaleDownAt = g.threshold - g.band;
  return `
    <div class="group-card" data-group="${esc(g.id)}">
      <div class="group-card__head">
        <div>
          <div class="group-card__name">${esc(g.name)}</div>
          <div class="group-card__meta">
            <span>${esc(g.tenantId)}</span>
            <span>${g.vcpu} vCPU · ${fmt(g.ramGB, 1)} GB · ${esc(imageName(g.image))}</span>
            <span>min ${g.minCount} · max ${g.maxCount}</span>
            <span>threshold ${g.threshold}%</span>
            <span>${g.simulate ? 'simulated load' : 'pinned load'}</span>
          </div>
        </div>
        <span class="chip ${g.enabled ? 'chip--run' : 'chip--term'}">${g.enabled ? 'active' : 'paused'}</span>
      </div>

      <div class="group-meter">
        <div class="group-meter__top">
          <span>Simulated avg CPU · <b>${fmt(load, 1)}%</b> <span class="muted">/ ${g.count} of max ${g.maxCount} VMs</span></span>
          <span class="mono tiny muted">scale ↑ &gt; ${g.threshold}% · ↓ &lt; ${fmt(scaleDownAt, 1)}%</span>
        </div>
        <div class="bar" data-alert-at="${g.threshold}">
          <div class="bar__fill" data-pct="${load}"></div>
        </div>
        <div class="mono tiny muted mt-4">threshold ${g.threshold}% · scale-down line ${fmt(scaleDownAt, 1)}%</div>
      </div>

      <div class="group-controls">
        <input class="input" type="number" min="1" max="100" step="1" value="${Math.round(load)}" data-load-input="${esc(g.id)}" aria-label="Simulated CPU load percent" />
        <button class="btn btn--sm btn--solid" data-gop="load" data-gid="${esc(g.id)}">Set load</button>
        <button class="btn btn--sm" data-gop="surge" data-gid="${esc(g.id)}">Surge 90%</button>
        <button class="btn btn--sm" data-gop="calm" data-gid="${esc(g.id)}">Calm 10%</button>
        <button class="btn btn--sm" data-gop="simulate" data-gid="${esc(g.id)}">${g.simulate ? 'Pin load' : 'Resume simulation'}</button>
        <button class="btn btn--sm btn--alert" data-gop="delete" data-gid="${esc(g.id)}">${icons.trash}Delete</button>
      </div>

      ${g.lastAction ? `<div class="group-action">LAST ACTION · <b>${esc(g.lastAction)}</b> ${g.lastActionAt ? `· ${esc(timeAgo(g.lastActionAt))}` : ''}</div>` : ''}

      <div class="group-members">
        ${g.members.length ? g.members.map((m) => `<span class="group-member ${m.state === 'Stopped' ? 'is-stopped' : ''}" title="${esc(m.id)} · ${esc(m.state)} · ${esc(m.hostId || '—')}"><i class="sw"></i>${esc(m.name)} <span class="ghost">${esc(m.hostId || '—')}</span></span>`).join('') : '<span class="hint">No members right now.</span>'}
      </div>
    </div>`;
}

function bindOptimise(root, ctx, groups) {
  $('#opt-refresh', root).addEventListener('click', () => ctx.refresh());

  // consolidation
  const conBtn = $('#con-btn', root);
  conBtn.addEventListener('click', async () => {
    if (conBtn.classList.contains('is-loading')) return;
    conBtn.classList.add('is-loading');
    try {
      const res = await api.post('/api/maintenance/consolidate');
      opt.lastCon = res;
      toast(`Moved ${res.moved} VM(s); ${res.poweredOff.length} host(s) powered off. ${fmt(res.energy.kwSavedNow, 2)} kW saved.`, 'ok', 'Consolidated');
      ctx.refresh();
    } catch (err) {
      toast(err.message || 'Consolidation failed', 'error', 'Consolidate');
      conBtn.classList.remove('is-loading');
    }
  });

  // heatmap controls
  $$('#hm-metric button', root).forEach((b) => b.addEventListener('click', () => { opt.hm.metric = b.dataset.metric; ctx.refresh(); }));
  $('#hm-bucket', root).addEventListener('change', (e) => { opt.hm.bucketMinutes = Number(e.target.value); ctx.refresh(); });

  // groups
  $$('[data-gop]', root).forEach((btn) => btn.addEventListener('click', async () => {
    const gid = btn.dataset.gid;
    const g = groups.find((x) => x.id === gid);
    if (!g) return;
    const op = btn.dataset.gop;
    try {
      if (op === 'delete') {
        const ok = await ctx.confirm({
          eyebrow: 'Auto-scaling group',
          title: `Delete "${g.name}"?`,
          body: `<div class="kv"><span>Members terminated</span><b>${g.count}</b></div><div class="kv"><span>Tenant</span><b>${esc(g.tenantId)}</b></div><p class="small muted mt-12">Member VMs are terminated and their open Running periods are closed. This cannot be undone.</p>`,
          confirmLabel: 'Delete group',
          danger: true,
        });
        if (!ok) return;
        const res = await api.del(`/api/autoscale/groups/${gid}`);
        toast(`Group deleted · ${res.terminated} member VM(s) terminated.`, 'ok', 'Auto-scaling');
        ctx.refresh();
        return;
      }
      if (op === 'simulate') {
        await api.patch(`/api/autoscale/groups/${gid}`, { simulate: !g.simulate });
        toast(g.simulate ? 'Load pinned — simulation paused for this group.' : 'Background simulation resumed.', 'ok', 'Auto-scaling');
        ctx.refresh();
        return;
      }
      let load;
      if (op === 'surge') load = 90;
      else if (op === 'calm') load = 10;
      else {
        const input = root.querySelector(`[data-load-input="${CSS.escape(gid)}"]`);
        load = Number(input?.value);
        if (!Number.isFinite(load) || load < 0 || load > 100) { toast('Load must be a number between 0 and 100.', 'error', 'Auto-scaling'); return; }
      }
      const res = await api.patch(`/api/autoscale/groups/${gid}`, { load });
      const ev = res.evaluation || {};
      let msg = `Load set to ${fmt(load, 1)}% — no scaling needed.`;
      if (ev.action === 'scale_up') msg = `Load ${fmt(load, 1)}% crossed ${g.threshold}% — added ${ev.vm.name}.`;
      if (ev.action === 'scale_down') msg = `Load ${fmt(load, 1)}% fell below ${fmt(g.threshold - g.band, 1)}% — removed ${ev.vmName}.`;
      if (ev.action === 'scale_up_rejected') msg = `Wanted to scale up, but placement was rejected: ${ev.reason}`;
      toast(msg, ev.action === 'scale_up_rejected' ? 'error' : 'ok', 'Auto-scaling');
      ctx.refresh();
    } catch (err) {
      toast(err.message || 'Group update failed', 'error', 'Auto-scaling');
    }
  }));

  // create group
  const form = $('#group-form', root);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#g-submit', root);
    const body = {
      name: $('#g-name', root).value.trim(),
      tenantId: $('#g-tenant', root).value,
      image: $('#g-image', root).value,
      vcpu: Number($('#g-vcpu', root).value),
      ramGB: Number($('#g-ram', root).value),
      minCount: Number($('#g-min', root).value),
      maxCount: Number($('#g-max', root).value),
      threshold: Number($('#g-thr', root).value),
      load: 35,
      simulate: true,
    };
    if (!body.name) { toast('Give the group a name.', 'error', 'Auto-scaling'); return; }
    btn.classList.add('is-loading');
    try {
      const res = await api.post('/api/autoscale/groups', body);
      toast(`Group "${res.group.name}" created with ${res.group.count} member VM(s).`, 'ok', 'Auto-scaling');
      ctx.refresh();
    } catch (err) {
      toast(err.message || 'Could not create group', 'error', 'Auto-scaling');
    } finally {
      btn.classList.remove('is-loading');
    }
  });
}

function siteFoot() {
  return `
    <footer class="site-foot">
      <span>NimbusLab · Mini IaaS Console</span>
      <span>4 hosts × 16 cores / 32 GB · 1.5× CPU overcommit · Best-Fit default</span>
      <span>₹3 / vCPU-h + ₹0.50 / GB-h</span>
    </footer>`;
}
