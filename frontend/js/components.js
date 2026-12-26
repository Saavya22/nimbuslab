/* NimbusLab — shared render helpers (pure functions returning HTML strings). */
import { esc, fmt, stateChip, icons, imageName, timeAgo, fmtDateTime, animateBars, animateNumber, $, $$ } from './util.js';

export function meter({ label, used, cap, unit = '', pct, alertAt, hint = '' }) {
  const p = pct !== undefined ? pct : cap ? (used / cap) * 100 : 0;
  return `
    <div class="meter">
      <div class="meter__top">
        <span>${esc(label)}${hint ? ` <span class="muted tiny">${esc(hint)}</span>` : ''}</span>
        <span class="meter__val"><b>${fmt(used, 1)}</b> / ${fmt(cap, 0)} ${esc(unit)}</span>
      </div>
      <div class="bar" ${alertAt ? `data-alert-at="${alertAt}"` : ''}><div class="bar__fill" data-pct="${Math.max(0, Math.min(100, p))}"></div></div>
    </div>`;
}

export function hostCard(host, { migrate = false, index = 0 } = {}) {
  const off = host.state === 'off';
  const vms = host.vms.length
    ? host.vms.map((v) => `
        <div class="host-vm ${v.state === 'Stopped' ? 'is-stopped' : ''}">
          <span class="host-vm__name" title="${esc(v.name)}">${esc(v.name)}</span>
          <span class="host-vm__spec">${v.vcpu}c · ${fmt(v.ramGB, 1)}G · ${esc(v.state)}</span>
          ${migrate && v.state === 'Running' ? `<button class="btn btn--sm" data-migrate="${esc(v.id)}" title="Live migrate this VM">Move</button>` : ''}
        </div>`).join('')
    : '<div class="host-empty">No VMs placed on this host</div>';

  return `
    <article class="card card--hover host-card ${off ? 'is-off' : ''}" style="animation-delay:${index * 60}ms" data-host="${esc(host.id)}">
      <div class="host-card__top">
        <div>
          <div class="host-card__id">${esc(host.id).toUpperCase()}</div>
          <div class="host-card__name">${host.physical.cores} cores · ${host.physical.ramGB} GB RAM</div>
        </div>
        <span class="chip ${off ? 'chip--term' : 'chip--run'}">${off ? '' : '<i class="chip__dot"></i>'}${off ? 'Powered off' : 'On'}</span>
      </div>
      <div class="host-card__specs">
        <div class="host-card__spec"><span class="label">Physical</span><b>${host.physical.cores}c/${host.physical.ramGB}G</b></div>
        <div class="host-card__spec"><span class="label">Virtual</span><b>${host.virtual.vcpu} vCPU</b></div>
        <div class="host-card__spec"><span class="label">Overcommit</span><b>${fmt(host.overcommit, 2)}×</b></div>
      </div>
      <div class="host-card__meters">
        ${meter({ label: 'vCPU used', used: host.used.vcpu, cap: host.virtual.vcpu, unit: 'vCPU', pct: host.usagePct.vcpu, alertAt: 90, hint: `· ${fmt(host.free.vcpu, 1)} free` })}
        ${meter({ label: 'RAM used', used: host.used.ramGB, cap: host.virtual.ramGB, unit: 'GB', pct: host.usagePct.ram, alertAt: 90, hint: `· ${fmt(host.free.ramGB, 1)} free` })}
      </div>
      <div class="host-card__vms">
        <div class="row row--between">
          <span class="label">Resident VMs · ${host.runningCount} running${host.stoppedCount ? ` · ${host.stoppedCount} stopped` : ''}</span>
        </div>
        ${vms}
      </div>
      ${off ? '<span class="host-card__off">ASLEEP</span>' : ''}
    </article>`;
}

export function kpi({ label, value, decimals = 0, prefix = '', suffix = '', note = '', icon = '' }) {
  return `
    <div class="kpi">
      <div class="kpi__top">
        <span class="label">${esc(label)}</span>
        ${icon ? `<span style="opacity:.55">${icon}</span>` : ''}
      </div>
      <div>
        <div class="kpi__value"><span data-count="${Number(value) || 0}" data-decimals="${decimals}" data-prefix="${esc(prefix)}" data-suffix="${esc(suffix)}">0</span></div>
        <div class="kpi__note mt-8">${note}</div>
      </div>
    </div>`;
}

export function vmSpec(vm) {
  return `${vm.vcpu} vCPU · ${fmt(vm.ramGB, 1)} GB`;
}

export function vmTableRow(vm, { index = 0, admin = false, actions = true, showTenant = admin } = {}) {
  const host = vm.state === 'Terminated' ? (vm.lastHostId ? `was ${vm.lastHostId}` : '—') : (vm.hostId || '—');
  return `
    <tr style="--i:${index}" data-vm="${esc(vm._id)}">
      <td>
        <div class="cell-strong">${esc(vm.name)}</div>
        <div class="cell-sub">${esc(vm._id.slice(0, 8))}</div>
      </td>
      ${showTenant ? `<td><span class="mono small">${esc(vm.tenantId)}</span></td>` : ''}
      <td>${esc(imageName(vm.image))}</td>
      <td class="mono small tnum">${vmSpec(vm)}</td>
      <td>${stateChip(vm.state)}</td>
      <td class="mono small">${esc(host)}</td>
      ${actions ? `<td>
        <div class="actions">
          ${vm.state === 'Stopped' ? `<button class="btn btn--sm" data-act="start" data-id="${esc(vm._id)}" title="Start VM">${icons.play}Start</button>` : ''}
          ${vm.state === 'Running' ? `<button class="btn btn--sm" data-act="stop" data-id="${esc(vm._id)}" title="Stop VM">${icons.stop}Stop</button>` : ''}
          ${admin && vm.state === 'Running' ? `<button class="btn btn--sm" data-act="migrate" data-id="${esc(vm._id)}" title="Live migrate">${icons.move}Move</button>` : ''}
          ${vm.state !== 'Terminated' ? `<button class="btn btn--sm btn--alert" data-act="terminate" data-id="${esc(vm._id)}" title="Terminate VM">${icons.trash}Kill</button>` : '<span class="muted tiny mono">released</span>'}
        </div>
      </td>` : ''}
    </tr>`;
}

export function eventMarkClass(type = '') {
  if (/rejected/.test(type)) return 'is-alert';
  if (/\.stop|\.terminate|power_off|scale_down|policy_changed|group_deleted/.test(type)) return 'is-muted';
  return '';
}

export function eventTypeClass(type = '') {
  if (/rejected/.test(type)) return 'is-alert';
  if (/^vm\.(start|create)$|migrate|consolidat/.test(type) || /^autoscale\.scale_up$/.test(type)) return 'is-ink';
  return '';
}

export function eventsList(events, { compact = false } = {}) {
  if (!events.length) return '<div class="empty"><div class="empty__title">No events yet</div><div class="empty__text">Activity will appear here as soon as something happens in the pool.</div></div>';
  return `<div class="activity">${events.map((e, i) => `
    <div class="activity__item" style="--i:${i}">
      <span class="activity__time" title="${esc(fmtDateTime(e.ts))}">${esc(compact ? timeAgo(e.ts) : fmtDateTime(e.ts))}</span>
      <span class="activity__mark ${eventMarkClass(e.type)}"></span>
      <div class="activity__msg">
        ${compact ? '' : `<span class="event-type ${eventTypeClass(e.type)}">${esc(e.type)}</span> `}${esc(e.message || e.type)}
        ${compact ? '' : `<div class="cell-sub">${esc(e.actor?.username || 'system')} · ${esc(e.actor?.role || 'system')}${e.tenantId ? ` · ${esc(e.tenantId)}` : ''}</div>`}
      </div>
    </div>`).join('')}</div>`;
}

/** Animate KPI numbers + bars inside a freshly rendered root. */
export function hydrate(root) {
  animateBars(root);
  const silent = Boolean(root.classList && root.classList.contains('is-silent'));
  $$('[data-count]', root).forEach((el) => {
    const decimals = Number(el.dataset.decimals) || 0;
    const prefix = el.dataset.prefix || '';
    const suffix = el.dataset.suffix || '';
    const value = Number(el.dataset.count) || 0;
    if (silent) {
      // background poll: update values without replaying the count-up
      el.textContent = `${prefix}${value.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`;
      return;
    }
    animateNumber(el, value, { decimals, prefix, suffix, duration: 750 });
  });
}

export function pageHead({ eyebrow, title, sub = '', actions = '' }) {
  return `
    <div class="page-head">
      <div>
        ${eyebrow ? `<span class="eyebrow">${esc(eyebrow)}</span>` : ''}
        <h1 class="page-head__title">${title}</h1>
        ${sub ? `<p class="page-head__sub">${sub}</p>` : ''}
      </div>
      ${actions ? `<div class="page-head__actions row row--wrap">${actions}</div>` : ''}
    </div>`;
}

export function sectionHead({ idx = '', title, note = '', right = '' }) {
  return `
    <div class="section-head">
      <div>
        <div class="section-title">${idx ? `<span class="idx">${esc(idx)}</span>` : ''}${esc(title)}</div>
        ${note ? `<div class="section-note">${note}</div>` : ''}
      </div>
      ${right}
    </div>`;
}
