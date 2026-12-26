/**
 * Core IaaS engine: hosts, placement, VM lifecycle, migrations, metering & billing.
 * All state is read from / written to MongoDB on every call (stateless API).
 */
const crypto = require('crypto');
const { config, hostIds } = require('./config');
const { col } = require('./db');
const { TENANTS } = require('./seed');

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : String(Number(Number(n).toFixed(2))));
const clone = (o) => JSON.parse(JSON.stringify(o));
const newId = () => crypto.randomUUID();

// ---------------------------------------------------------------------------
// Event log (append-only). `ts` is kept strictly increasing so bill periods
// computed from the log always have a deterministic order.
// ---------------------------------------------------------------------------
let lastTs = 0;
function nextTs() {
  lastTs = Math.max(Date.now(), lastTs + 1);
  return new Date(lastTs);
}

async function logEvent(ev) {
  const doc = {
    _id: newId(),
    ts: nextTs(),
    type: ev.type,
    vmId: ev.vmId || null,
    vmName: ev.vmName || null,
    tenantId: ev.tenantId || null,
    hostId: ev.hostId || null,
    fromHostId: ev.fromHostId || null,
    toHostId: ev.toHostId || null,
    actor: ev.actor || { username: 'system', role: 'system' },
    message: ev.message || '',
    meta: ev.meta || {},
  };
  await col('events').insertOne(doc);
  return doc;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
async function getSettings() {
  const s = await col('settings').findOne({ _id: 'global' });
  return { placementPolicy: (s && s.placementPolicy) || config.params.defaultPolicy };
}

async function setPolicy(policy) {
  if (!['best-fit', 'first-fit'].includes(policy)) {
    throw new HttpError(400, "policy must be 'best-fit' or 'first-fit'");
  }
  await col('settings').updateOne({ _id: 'global' }, { $set: { placementPolicy: policy, updatedAt: new Date() } }, { upsert: true });
  return { placementPolicy: policy };
}

// ---------------------------------------------------------------------------
// Hosts + live usage
// ---------------------------------------------------------------------------
const ACTIVE_STATES = ['Running', 'Stopped'];

async function getHostsWithUsage() {
  const [hosts, vms] = await Promise.all([
    col('hosts').find({}).sort({ _id: 1 }).toArray(),
    col('vms').find({ state: { $in: ACTIVE_STATES } }).toArray(),
  ]);
  const order = new Map(hostIds().map((id, i) => [id, i]));
  hosts.sort((a, b) => (order.get(a._id) ?? 99) - (order.get(b._id) ?? 99));

  return hosts.map((h) => {
    const onHost = vms.filter((v) => v.hostId === h._id);
    const running = onHost.filter((v) => v.state === 'Running');
    const stopped = onHost.filter((v) => v.state === 'Stopped');
    const usedVcpu = running.reduce((s, v) => s + v.vcpu, 0);
    const usedRam = running.reduce((s, v) => s + v.ramGB, 0);
    const freeVcpu = Math.max(0, h.vcpu - usedVcpu);
    const freeRam = Math.max(0, h.ramGB - usedRam);
    return {
      id: h._id,
      name: h.name,
      state: h.state, // 'on' | 'off'
      physical: { cores: h.cores, ramGB: h.ramGB },
      virtual: { vcpu: h.vcpu, ramGB: h.ramGB },
      overcommit: Number((h.vcpu / h.cores).toFixed(2)),
      used: { vcpu: usedVcpu, ramGB: Number(usedRam.toFixed(2)) },
      free: { vcpu: freeVcpu, ramGB: Number(freeRam.toFixed(2)) },
      usagePct: {
        vcpu: h.vcpu ? Number(((usedVcpu / h.vcpu) * 100).toFixed(1)) : 0,
        ram: h.ramGB ? Number(((usedRam / h.ramGB) * 100).toFixed(1)) : 0,
      },
      runningCount: running.length,
      stoppedCount: stopped.length,
      vms: onHost.map((v) => ({ id: v._id, name: v.name, tenantId: v.tenantId, vcpu: v.vcpu, ramGB: v.ramGB, state: v.state })),
    };
  });
}

// ---------------------------------------------------------------------------
// Placement: First-Fit and Best-Fit
// ---------------------------------------------------------------------------
function fits(host, vcpu, ramGB) {
  return host.free.vcpu >= vcpu && host.free.ramGB >= ramGB;
}

/**
 * Exact rejection reason, e.g. "no host has 12 GB free RAM".
 * RAM is reported first (it can never be overcommitted); the secondary
 * blocker and the largest free capacity go into `detail`.
 */
function rejectionReason(hosts, vcpu, ramGB) {
  const maxFreeRam = Math.max(0, ...hosts.map((h) => h.free.ramGB));
  const maxFreeVcpu = Math.max(0, ...hosts.map((h) => h.free.vcpu));
  const noRam = ramGB > maxFreeRam;
  const noCpu = vcpu > maxFreeVcpu;
  let reason;
  if (noRam) reason = `no host has ${fmt(ramGB)} GB free RAM`;
  else if (noCpu) reason = `no host has ${fmt(vcpu)} vCPU free`;
  else reason = 'no active host can fit this VM';
  const detail = [`largest free capacity on any host: ${fmt(maxFreeRam)} GB RAM, ${fmt(maxFreeVcpu)} vCPU`];
  if (noRam && noCpu) detail.push(`also no host has ${fmt(vcpu)} vCPU free`);
  return { reason, detail: detail.join('; ') };
}

/**
 * Pick a host. `candidates` may be pre-filtered (e.g. migration targets).
 * Best-Fit = tightest remaining capacity after placement (smallest leftover).
 * First-Fit = first host in host-1..host-4 order that fits.
 */
function pickHost(candidates, vcpu, ramGB, policy, preferredHostId = null) {
  const eligible = candidates.filter((h) => fits(h, vcpu, ramGB));
  if (!eligible.length) {
    const { reason, detail } = rejectionReason(candidates, vcpu, ramGB);
    return { host: null, reason, detail };
  }
  if (policy === 'first-fit') {
    return { host: eligible[0] };
  }
  // best-fit: minimise normalised leftover; prefer already powered-on hosts, then host order
  const score = (h) => {
    const leftCpu = (h.free.vcpu - vcpu) / h.virtual.vcpu;
    const leftRam = (h.free.ramGB - ramGB) / h.virtual.ramGB;
    return leftCpu + leftRam;
  };
  const sorted = [...eligible].sort((a, b) => {
    const offA = a.state === 'off' ? 1 : 0;
    const offB = b.state === 'off' ? 1 : 0;
    if (offA !== offB) return offA - offB;
    return score(a) - score(b) || (a.id < b.id ? -1 : 1);
  });
  return { host: sorted[0] };
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------
async function validateVmSpec({ name, tenantId, vcpu, ramGB, image }) {
  const errors = [];
  const cleanName = String(name || '').trim();
  if (!cleanName) errors.push('name is required');
  if (cleanName.length > 60) errors.push('name must be 60 characters or fewer');
  if (!tenantId) errors.push('tenant is required');
  else {
    const t = await col('tenants').findOne({ _id: tenantId });
    if (!t) errors.push(`unknown tenant '${tenantId}'`);
  }
  const v = Number(vcpu);
  if (!Number.isInteger(v) || v < config.limits.minVcpuPerVm) errors.push('vCPU must be a whole number of at least 1');
  const r = Number(ramGB);
  if (!Number.isFinite(r) || r < config.limits.minRamPerVm) errors.push('RAM must be a number of at least 1 GB');
  if (!config.images.some((i) => i.id === image)) errors.push(`unknown OS image '${image}'`);
  if (errors.length) throw new HttpError(400, errors.join('; '), { errors });
  return { name: cleanName, tenantId, vcpu: v, ramGB: r, image };
}

// ---------------------------------------------------------------------------
// VM creation
// ---------------------------------------------------------------------------
async function createVm(input, actor, opts = {}) {
  const spec = await validateVmSpec(input);
  const [settings, hosts] = await Promise.all([getSettings(), getHostsWithUsage()]);
  const policy = settings.placementPolicy;
  const { host, reason, detail } = pickHost(hosts, spec.vcpu, spec.ramGB, policy);

  if (!host) {
    const msg = reason;
    await logEvent({
      type: 'vm.create.rejected', vmName: spec.name, tenantId: spec.tenantId, actor,
      message: `Create rejected for "${spec.name}" (${spec.vcpu} vCPU, ${spec.ramGB} GB): ${msg}`,
      meta: { vcpu: spec.vcpu, ramGB: spec.ramGB, policy, detail },
    });
    return { rejected: true, reason: msg, detail, policy };
  }

  if (host.state === 'off') await powerOnHost(host.id, actor, 'request for VM placement');

  const vm = {
    _id: newId(),
    name: spec.name,
    tenantId: spec.tenantId,
    vcpu: spec.vcpu,
    ramGB: spec.ramGB,
    image: spec.image,
    state: 'Running',
    hostId: host.id,
    createdAt: new Date(),
    createdBy: actor.username,
    updatedAt: new Date(),
    stoppedAt: null,
    terminatedAt: null,
    groupId: opts.groupId || null,
    autoCreated: Boolean(opts.autoCreated),
  };
  await col('vms').insertOne(vm);

  await logEvent({
    type: 'vm.create', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
    message: `Created "${vm.name}" for ${vm.tenantId} on ${vm.hostId} (${policy})`,
    meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, image: vm.image, policy },
  });
  await logEvent({
    type: 'vm.start', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
    message: `"${vm.name}" started on ${vm.hostId}`,
    meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: opts.autoCreated ? 'autoscale' : 'created' },
  });
  return { rejected: false, vm, hostId: host.id, policy };
}

async function powerOnHost(hostId, actor, why = '') {
  const res = await col('hosts').updateOne({ _id: hostId, state: 'off' }, { $set: { state: 'on' } });
  if (res.modifiedCount) {
    await logEvent({ type: 'host.power_on', hostId, actor, message: `${hostId} powered on${why ? ` (${why})` : ''}` });
  }
}

// ---------------------------------------------------------------------------
// Lifecycle: start / stop / terminate / migrate
// ---------------------------------------------------------------------------
async function getVm(id) {
  const vm = await col('vms').findOne({ _id: id });
  if (!vm) throw new HttpError(404, `VM '${id}' not found`);
  return vm;
}

async function stopVm(vm, actor) {
  if (vm.state === 'Stopped') throw new HttpError(409, `VM "${vm.name}" is already stopped`);
  if (vm.state === 'Terminated') throw new HttpError(409, `VM "${vm.name}" is terminated and cannot be stopped`);
  await col('vms').updateOne({ _id: vm._id }, { $set: { state: 'Stopped', stoppedAt: new Date(), updatedAt: new Date() } });
  await logEvent({
    type: 'vm.stop', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
    message: `"${vm.name}" stopped on ${vm.hostId} — resources released, placement kept`,
    meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'stop' },
  });
  return { ...vm, state: 'Stopped' };
}

async function startVm(vm, actor) {
  if (vm.state === 'Running') throw new HttpError(409, `VM "${vm.name}" is already running`);
  if (vm.state === 'Terminated') throw new HttpError(409, `VM "${vm.name}" is terminated and cannot be started`);

  const [settings, hosts] = await Promise.all([getSettings(), getHostsWithUsage()]);
  const policy = settings.placementPolicy;
  const current = hosts.find((h) => h.id === vm.hostId);

  // 1) Try the VM's own host first
  if (current && fits(current, vm.vcpu, vm.ramGB)) {
    if (current.state === 'off') await powerOnHost(current.id, actor, 'VM restart');
    await col('vms').updateOne({ _id: vm._id }, { $set: { state: 'Running', stoppedAt: null, updatedAt: new Date() } });
    await logEvent({
      type: 'vm.start', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: current.id, actor,
      message: `"${vm.name}" restarted on ${current.id}`,
      meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'restart' },
    });
    return { vm: { ...vm, state: 'Running' }, migrated: false };
  }

  // 2) Host is full → try automatic migration to another host
  const others = hosts.filter((h) => h.id !== vm.hostId);
  const { host: target, reason, detail } = pickHost(others, vm.vcpu, vm.ramGB, policy);
  if (!target) {
    const msg = `cannot restart "${vm.name}": ${vm.hostId} has ${fmt(current ? current.free.ramGB : 0)} GB free RAM and ${fmt(current ? current.free.vcpu : 0)} vCPU free; ${reason}`;
    await logEvent({
      type: 'vm.start.rejected', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
      message: msg, meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'no capacity on own host or any other', detail },
    });
    throw new HttpError(409, msg, { code: 'RESTART_REJECTED', detail });
  }
  if (target.state === 'off') await powerOnHost(target.id, actor, 'auto-migration on restart');
  const from = vm.hostId;
  await col('vms').updateOne({ _id: vm._id }, { $set: { state: 'Running', hostId: target.id, stoppedAt: null, updatedAt: new Date() } });
  await logEvent({
    type: 'vm.migrate', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, fromHostId: from, toHostId: target.id, actor,
    message: `"${vm.name}" auto-migrated ${from} → ${target.id} to restart (own host was full)`,
    meta: { auto: true, reason: 'restart', vcpu: vm.vcpu, ramGB: vm.ramGB },
  });
  await logEvent({
    type: 'vm.start', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: target.id, actor,
    message: `"${vm.name}" restarted on ${target.id} after auto-migration`,
    meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'restart-after-auto-migrate', migratedFrom: from },
  });
  return { vm: { ...vm, state: 'Running', hostId: target.id }, migrated: true, from, to: target.id };
}

async function terminateVm(vm, actor) {
  if (vm.state === 'Terminated') throw new HttpError(409, `VM "${vm.name}" is already terminated`);
  if (vm.state === 'Running') {
    await logEvent({
      type: 'vm.stop', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
      message: `"${vm.name}" stopped (terminated)`, meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'terminated' },
    });
  }
  const now = new Date();
  await col('vms').updateOne(
    { _id: vm._id },
    { $set: { state: 'Terminated', hostId: null, lastHostId: vm.hostId, terminatedAt: now, updatedAt: now } }
  );
  await logEvent({
    type: 'vm.terminate', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
    message: `"${vm.name}" terminated — resources released`, meta: { lastHostId: vm.hostId },
  });
  return { ...vm, state: 'Terminated', hostId: null };
}

async function migrateVm(vm, targetHostId, actor) {
  if (!targetHostId) throw new HttpError(400, 'targetHostId is required for migrate');
  if (vm.state !== 'Running') throw new HttpError(409, `only a Running VM can be migrated (VM is ${vm.state})`);
  if (targetHostId === vm.hostId) throw new HttpError(409, `VM "${vm.name}" is already on ${targetHostId}`);
  const hosts = await getHostsWithUsage();
  const target = hosts.find((h) => h.id === targetHostId);
  if (!target) throw new HttpError(404, `target host '${targetHostId}' not found`);

  if (target.free.ramGB < vm.ramGB) {
    throw new HttpError(409, `target ${targetHostId} has only ${fmt(target.free.ramGB)} GB free RAM; ${fmt(vm.ramGB)} GB required`);
  }
  if (target.free.vcpu < vm.vcpu) {
    throw new HttpError(409, `target ${targetHostId} has only ${fmt(target.free.vcpu)} vCPU free; ${fmt(vm.vcpu)} vCPU required`);
  }

  if (target.state === 'off') await powerOnHost(target.id, actor, 'live migration target');
  const from = vm.hostId;
  await col('vms').updateOne({ _id: vm._id }, { $set: { hostId: target.id, updatedAt: new Date() } });
  await logEvent({
    type: 'vm.migrate', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, fromHostId: from, toHostId: target.id, actor,
    message: `"${vm.name}" live-migrated ${from} → ${target.id}`,
    meta: { auto: false, reason: 'manual', vcpu: vm.vcpu, ramGB: vm.ramGB },
  });
  return { ...vm, hostId: target.id };
}

/** PATCH /api/vms/:id dispatcher — action = start | stop | terminate | migrate */
async function patchVm(id, body, actor, canAccess) {
  const vm = await getVm(id);
  if (!canAccess(vm)) throw new HttpError(403, 'You do not have access to this VM');
  const action = String(body.action || '').toLowerCase();
  let result;
  if (action === 'start') result = await startVm(vm, actor);
  else if (action === 'stop') result = await stopVm(vm, actor);
  else if (action === 'terminate') result = await terminateVm(vm, actor);
  else if (action === 'migrate') result = await migrateVm(vm, body.targetHostId || body.targetHost, actor);
  else throw new HttpError(400, "action must be one of 'start', 'stop', 'terminate', 'migrate'");
  return { action, ...result, vm: await getVm(id) };
}

// ---------------------------------------------------------------------------
// Metering & billing — computed ONLY from Running periods in the event log
// ---------------------------------------------------------------------------
async function getBill(tenantId, now = new Date()) {
  const tenant = await col('tenants').findOne({ _id: tenantId });
  if (!tenant) throw new HttpError(404, `tenant '${tenantId}' not found`);

  const events = await col('events')
    .find({ tenantId, type: { $in: ['vm.start', 'vm.stop', 'vm.terminate'] } })
    .sort({ ts: 1 })
    .toArray();

  const open = new Map(); // vmId -> period
  const periods = [];
  for (const e of events) {
    if (e.type === 'vm.start') {
      if (open.has(e.vmId)) continue; // defensive: ignore duplicate start
      const p = {
        vmId: e.vmId,
        vmName: (e.meta && e.meta.name) || e.vmName,
        vcpu: Number((e.meta && e.meta.vcpu) ?? 1),
        ramGB: Number((e.meta && e.meta.ramGB) ?? 1),
        start: e.ts,
        end: null,
        ongoing: true,
      };
      open.set(e.vmId, p);
      periods.push(p);
    } else if (e.type === 'vm.stop' || e.type === 'vm.terminate') {
      const p = open.get(e.vmId);
      if (p) {
        p.end = e.ts;
        p.ongoing = false;
        open.delete(e.vmId);
      }
    }
  }

  const { ratePerVcpuHour, ratePerGbHour, symbol } = config.params.billing;
  const fmtDate = (d) => {
    const s = new Date(d).toISOString();
    return `${s.slice(0, 10)} ${s.slice(11, 19)} UTC`;
  };

  let totalVcpuHours = 0;
  let totalGbHours = 0;
  let totalCost = 0;
  const byVm = new Map();

  for (const p of periods) {
    const end = p.end || now;
    const seconds = Math.max(0, (end.getTime() - p.start.getTime()) / 1000);
    const hours = seconds / 3600;
    const vcpuHours = hours * p.vcpu;
    const gbHours = hours * p.ramGB;
    const cpuCost = vcpuHours * ratePerVcpuHour;
    const ramCost = gbHours * ratePerGbHour;
    const cost = cpuCost + ramCost;
    totalVcpuHours += vcpuHours;
    totalGbHours += gbHours;
    totalCost += cost;

    if (!byVm.has(p.vmId)) {
      byVm.set(p.vmId, { vmId: p.vmId, vmName: p.vmName, vcpu: p.vcpu, ramGB: p.ramGB, totalSeconds: 0, totalCost: 0, periods: [] });
    }
    const g = byVm.get(p.vmId);
    g.totalSeconds += seconds;
    g.totalCost += cost;
    g.periods.push({
      start: p.start.toISOString(),
      end: p.end ? p.end.toISOString() : null,
      startIst: fmtDate(p.start),
      endIst: p.end ? fmtDate(p.end) : 'running',
      seconds: Number(seconds.toFixed(1)),
      hours: Number(hours.toFixed(4)),
      vcpuHours: Number(vcpuHours.toFixed(4)),
      gbHours: Number(gbHours.toFixed(4)),
      cpuCost: Number(cpuCost.toFixed(4)),
      ramCost: Number(ramCost.toFixed(4)),
      cost: Number(cost.toFixed(4)),
      ongoing: p.ongoing,
    });
  }

  const vms = [...byVm.values()].map((g) => ({
    ...g,
    totalSeconds: Number(g.totalSeconds.toFixed(1)),
    totalHours: Number((g.totalSeconds / 3600).toFixed(4)),
    totalCost: Number(g.totalCost.toFixed(4)),
    periods: [...g.periods].reverse(),
  }));

  return {
    tenant: { id: tenant._id, name: tenant.name, dept: tenant.dept },
    generatedAt: now.toISOString(),
    method: 'Running periods from the event log (start → stop); time since creation is never billed',
    rates: { perVcpuHour: ratePerVcpuHour, perGbHour: ratePerGbHour, currency: 'INR', symbol },
    usage: {
      vcpuHours: Number(totalVcpuHours.toFixed(4)),
      gbHours: Number(totalGbHours.toFixed(4)),
      cpuCost: Number((totalVcpuHours * ratePerVcpuHour).toFixed(4)),
      ramCost: Number((totalGbHours * ratePerGbHour).toFixed(4)),
    },
    total: Number(totalCost.toFixed(2)),
    totalExact: Number(totalCost.toFixed(4)),
    symbol,
    vms,
  };
}

module.exports = {
  HttpError, fmt, clone, newId, logEvent,
  getSettings, setPolicy,
  getHostsWithUsage, fits, pickHost, rejectionReason,
  validateVmSpec, createVm, powerOnHost,
  getVm, startVm, stopVm, terminateVm, migrateVm, patchVm,
  getBill, TENANTS,
};
