/**
 * Core IaaS engine: hosts, placement, VM lifecycle, migrations, metering & billing.
 * All state is read from / written to Postgres (Neon) on every call — the API is stateless.
 *
 * Capacity-changing operations (create, start, migrate, consolidation) run in a
 * transaction that locks the host rows first, so two concurrent serverless
 * invocations can never over-allocate the same host.
 */
const crypto = require('crypto');
const { config, hostIds } = require('./config');
const db = require('./db');
const { rowToVm, rowToTenant } = require('./mappers');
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
const Q = (exec, text, params) => db.query(text, params, exec);

// ---------------------------------------------------------------------------
// Event log (append-only). `ts` is kept strictly increasing per process so bill
// periods computed from the log always have a deterministic order; `seq` breaks
// ties between concurrent serverless instances.
// ---------------------------------------------------------------------------
let lastTs = 0;
function nextTs() {
  lastTs = Math.max(Date.now(), lastTs + 1);
  return new Date(lastTs);
}

async function logEvent(ev, exec = null) {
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
  await Q(
    exec,
    `INSERT INTO events (id, ts, type, vm_id, vm_name, tenant_id, host_id, from_host_id, to_host_id, actor, message, meta)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      doc._id, doc.ts, doc.type, doc.vmId, doc.vmName, doc.tenantId, doc.hostId,
      doc.fromHostId, doc.toHostId, JSON.stringify(doc.actor), doc.message, JSON.stringify(doc.meta),
    ]
  );
  return doc;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
async function getSettings(exec = null) {
  const r = await Q(exec, "SELECT placement_policy FROM settings WHERE id = 'global'");
  return { placementPolicy: (r.rows[0] && r.rows[0].placement_policy) || config.params.defaultPolicy };
}

async function setPolicy(policy) {
  if (!['best-fit', 'first-fit'].includes(policy)) {
    throw new HttpError(400, "policy must be 'best-fit' or 'first-fit'");
  }
  await Q(
    null,
    `INSERT INTO settings (id, placement_policy, created_at, updated_at) VALUES ('global', $1, now(), now())
     ON CONFLICT (id) DO UPDATE SET placement_policy = EXCLUDED.placement_policy, updated_at = now()`,
    [policy]
  );
  return { placementPolicy: policy };
}

// ---------------------------------------------------------------------------
// Concurrency guards. Every capacity-changing transaction locks the host rows
// first (same order), then any VM row it touches — a single global lock order.
// ---------------------------------------------------------------------------
async function lockHosts(t) {
  await db.query('SELECT id FROM hosts ORDER BY id FOR UPDATE', [], t);
}

async function lockVm(id, t) {
  const r = await db.query('SELECT * FROM vms WHERE id = $1 FOR UPDATE', [id], t);
  return r.rows[0] ? rowToVm(r.rows[0]) : null;
}

// ---------------------------------------------------------------------------
// Hosts + live usage
// ---------------------------------------------------------------------------
const ACTIVE_STATES = ['Running', 'Stopped'];

async function getHostsWithUsage(exec = null) {
  const hres = await Q(exec, 'SELECT * FROM hosts ORDER BY id');
  const vres = await Q(exec, "SELECT * FROM vms WHERE state IN ('Running', 'Stopped')");
  const hosts = hres.rows.map((r) => ({
    _id: r.id, name: r.name, state: r.state,
    cores: Number(r.cores), ramGB: Number(r.ram_gb), vcpu: Number(r.vcpu),
  }));
  const vms = vres.rows.map(rowToVm);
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
async function validateVmSpec({ name, tenantId, vcpu, ramGB, image }, exec = null) {
  const errors = [];
  const cleanName = String(name || '').trim();
  if (!cleanName) errors.push('name is required');
  if (cleanName.length > 60) errors.push('name must be 60 characters or fewer');
  if (!tenantId) errors.push('tenant is required');
  else {
    const t = await Q(exec, 'SELECT id FROM tenants WHERE id = $1', [tenantId]);
    if (!t.rows.length) errors.push(`unknown tenant '${tenantId}'`);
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
  return db.tx(async (t) => {
    await lockHosts(t);
    const [settings, hosts] = [await getSettings(t), await getHostsWithUsage(t)];
    const policy = settings.placementPolicy;
    const { host, reason, detail } = pickHost(hosts, spec.vcpu, spec.ramGB, policy);

    if (!host) {
      const msg = reason;
      await logEvent({
        type: 'vm.create.rejected', vmName: spec.name, tenantId: spec.tenantId, actor,
        message: `Create rejected for "${spec.name}" (${spec.vcpu} vCPU, ${spec.ramGB} GB): ${msg}`,
        meta: { vcpu: spec.vcpu, ramGB: spec.ramGB, policy, detail },
      }, t);
      return { rejected: true, reason: msg, detail, policy };
    }

    if (host.state === 'off') await powerOnHost(host.id, actor, 'request for VM placement', t);

    const now = new Date();
    const vm = {
      _id: newId(),
      name: spec.name,
      tenantId: spec.tenantId,
      vcpu: spec.vcpu,
      ramGB: spec.ramGB,
      image: spec.image,
      state: 'Running',
      hostId: host.id,
      createdAt: now,
      createdBy: actor.username,
      updatedAt: now,
      stoppedAt: null,
      terminatedAt: null,
      groupId: opts.groupId || null,
      autoCreated: Boolean(opts.autoCreated),
    };
    await Q(
      t,
      `INSERT INTO vms (id, name, tenant_id, vcpu, ram_gb, image, state, host_id, created_at, created_by, updated_at, group_id, auto_created)
       VALUES ($1, $2, $3, $4, $5, $6, 'Running', $7, $8, $9, $8, $10, $11)`,
      [
        vm._id, vm.name, vm.tenantId, vm.vcpu, vm.ramGB, vm.image, vm.hostId,
        now, vm.createdBy, vm.groupId, vm.autoCreated,
      ]
    );

    await logEvent({
      type: 'vm.create', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
      message: `Created "${vm.name}" for ${vm.tenantId} on ${vm.hostId} (${policy})`,
      meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, image: vm.image, policy },
    }, t);
    await logEvent({
      type: 'vm.start', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
      message: `"${vm.name}" started on ${vm.hostId}`,
      meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: opts.autoCreated ? 'autoscale' : 'created' },
    }, t);
    return { rejected: false, vm, hostId: host.id, policy };
  });
}

async function powerOnHost(hostId, actor, why = '', exec = null) {
  const res = await Q(exec, "UPDATE hosts SET state = 'on' WHERE id = $1 AND state = 'off' RETURNING id", [hostId]);
  if (res.rows.length) {
    await logEvent({ type: 'host.power_on', hostId, actor, message: `${hostId} powered on${why ? ` (${why})` : ''}` }, exec);
  }
}

// ---------------------------------------------------------------------------
// Lifecycle: start / stop / terminate / migrate
// ---------------------------------------------------------------------------
async function getVm(id, exec = null) {
  const r = await Q(exec, 'SELECT * FROM vms WHERE id = $1', [id]);
  if (!r.rows.length) throw new HttpError(404, `VM '${id}' not found`);
  return rowToVm(r.rows[0]);
}

/** Assumes the host rows are already locked by the caller's transaction. */
async function stopVmTx(vm, actor, t) {
  if (vm.state === 'Stopped') throw new HttpError(409, `VM "${vm.name}" is already stopped`);
  if (vm.state === 'Terminated') throw new HttpError(409, `VM "${vm.name}" is terminated and cannot be stopped`);
  const now = new Date();
  await Q(t, "UPDATE vms SET state = 'Stopped', stopped_at = $1, updated_at = $1 WHERE id = $2", [now, vm._id]);
  await logEvent({
    type: 'vm.stop', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
    message: `"${vm.name}" stopped on ${vm.hostId} — resources released, placement kept`,
    meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'stop' },
  }, t);
  return { ...vm, state: 'Stopped' };
}

async function startVmTx(vm, actor, t) {
  if (vm.state === 'Running') throw new HttpError(409, `VM "${vm.name}" is already running`);
  if (vm.state === 'Terminated') throw new HttpError(409, `VM "${vm.name}" is terminated and cannot be started`);

  const [settings, hosts] = [await getSettings(t), await getHostsWithUsage(t)];
  const policy = settings.placementPolicy;
  const current = hosts.find((h) => h.id === vm.hostId);

  // 1) Try the VM's own host first
  if (current && fits(current, vm.vcpu, vm.ramGB)) {
    if (current.state === 'off') await powerOnHost(current.id, actor, 'VM restart', t);
    const now = new Date();
    await Q(t, "UPDATE vms SET state = 'Running', stopped_at = NULL, updated_at = $1 WHERE id = $2", [now, vm._id]);
    await logEvent({
      type: 'vm.start', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: current.id, actor,
      message: `"${vm.name}" restarted on ${current.id}`,
      meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'restart' },
    }, t);
    return { vm: { ...vm, state: 'Running', stoppedAt: null, updatedAt: now }, migrated: false };
  }

  // 2) Host is full → try automatic migration to another host
  const others = hosts.filter((h) => h.id !== vm.hostId);
  const { host: target, reason, detail } = pickHost(others, vm.vcpu, vm.ramGB, policy);
  if (!target) {
    const msg = `cannot restart "${vm.name}": ${vm.hostId} has ${fmt(current ? current.free.ramGB : 0)} GB free RAM and ${fmt(current ? current.free.vcpu : 0)} vCPU free; ${reason}`;
    await logEvent({
      type: 'vm.start.rejected', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
      message: msg, meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'no capacity on own host or any other', detail },
    }, t);
    // Return instead of throwing: the rejection event is part of the audit log and must
    // survive (a thrown error would roll the transaction back and lose it). The caller
    // turns this into a 409 after the transaction has committed.
    return { rejected: true, message: msg, detail };
  }
  if (target.state === 'off') await powerOnHost(target.id, actor, 'auto-migration on restart', t);
  const from = vm.hostId;
  const now = new Date();
  await Q(t, "UPDATE vms SET state = 'Running', host_id = $1, stopped_at = NULL, updated_at = $2 WHERE id = $3", [target.id, now, vm._id]);
  await logEvent({
    type: 'vm.migrate', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, fromHostId: from, toHostId: target.id, actor,
    message: `"${vm.name}" auto-migrated ${from} → ${target.id} to restart (own host was full)`,
    meta: { auto: true, reason: 'restart', vcpu: vm.vcpu, ramGB: vm.ramGB },
  }, t);
  await logEvent({
    type: 'vm.start', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: target.id, actor,
    message: `"${vm.name}" restarted on ${target.id} after auto-migration`,
    meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'restart-after-auto-migrate', migratedFrom: from },
  }, t);
  return { vm: { ...vm, state: 'Running', hostId: target.id, stoppedAt: null, updatedAt: now }, migrated: true, from, to: target.id };
}

async function terminateVmTx(vm, actor, t) {
  if (vm.state === 'Terminated') throw new HttpError(409, `VM "${vm.name}" is already terminated`);
  if (vm.state === 'Running') {
    await logEvent({
      type: 'vm.stop', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
      message: `"${vm.name}" stopped (terminated)`, meta: { vcpu: vm.vcpu, ramGB: vm.ramGB, reason: 'terminated' },
    }, t);
  }
  const now = new Date();
  await Q(
    t,
    "UPDATE vms SET state = 'Terminated', host_id = NULL, last_host_id = $1, terminated_at = $2, updated_at = $2 WHERE id = $3",
    [vm.hostId, now, vm._id]
  );
  await logEvent({
    type: 'vm.terminate', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, hostId: vm.hostId, actor,
    message: `"${vm.name}" terminated — resources released`, meta: { lastHostId: vm.hostId },
  }, t);
  return { ...vm, state: 'Terminated', hostId: null, lastHostId: vm.hostId };
}

async function migrateVmTx(vm, targetHostId, actor, t) {
  if (!targetHostId) throw new HttpError(400, 'targetHostId is required for migrate');
  if (vm.state !== 'Running') throw new HttpError(409, `only a Running VM can be migrated (VM is ${vm.state})`);
  if (targetHostId === vm.hostId) throw new HttpError(409, `VM "${vm.name}" is already on ${targetHostId}`);
  const hosts = await getHostsWithUsage(t);
  const target = hosts.find((h) => h.id === targetHostId);
  if (!target) throw new HttpError(404, `target host '${targetHostId}' not found`);

  if (target.free.ramGB < vm.ramGB) {
    throw new HttpError(409, `target ${targetHostId} has only ${fmt(target.free.ramGB)} GB free RAM; ${fmt(vm.ramGB)} GB required`);
  }
  if (target.free.vcpu < vm.vcpu) {
    throw new HttpError(409, `target ${targetHostId} has only ${fmt(target.free.vcpu)} vCPU free; ${fmt(vm.vcpu)} vCPU required`);
  }

  if (target.state === 'off') await powerOnHost(target.id, actor, 'live migration target', t);
  const from = vm.hostId;
  const now = new Date();
  await Q(t, 'UPDATE vms SET host_id = $1, updated_at = $2 WHERE id = $3', [target.id, now, vm._id]);
  await logEvent({
    type: 'vm.migrate', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, fromHostId: from, toHostId: target.id, actor,
    message: `"${vm.name}" live-migrated ${from} → ${target.id}`,
    meta: { auto: false, reason: 'manual', vcpu: vm.vcpu, ramGB: vm.ramGB },
  }, t);
  return { ...vm, hostId: target.id, updatedAt: now };
}

const vmIdOf = (vmOrId) => (typeof vmOrId === 'string' ? vmOrId : vmOrId._id);

async function stopVm(vmOrId, actor) {
  const id = vmIdOf(vmOrId);
  return db.tx(async (t) => {
    await lockHosts(t);
    const vm = await lockVm(id, t);
    if (!vm) throw new HttpError(404, `VM '${id}' not found`);
    return stopVmTx(vm, actor, t);
  });
}

async function startVm(vmOrId, actor) {
  const id = vmIdOf(vmOrId);
  const out = await db.tx(async (t) => {
    await lockHosts(t);
    const vm = await lockVm(id, t);
    if (!vm) throw new HttpError(404, `VM '${id}' not found`);
    return startVmTx(vm, actor, t);
  });
  if (out.rejected) throw new HttpError(409, out.message, { code: 'RESTART_REJECTED', detail: out.detail });
  return out;
}

async function terminateVm(vmOrId, actor) {
  const id = vmIdOf(vmOrId);
  return db.tx(async (t) => {
    await lockHosts(t);
    const vm = await lockVm(id, t);
    if (!vm) throw new HttpError(404, `VM '${id}' not found`);
    return terminateVmTx(vm, actor, t);
  });
}

async function migrateVm(vmOrId, targetHostId, actor) {
  const id = vmIdOf(vmOrId);
  return db.tx(async (t) => {
    await lockHosts(t);
    const vm = await lockVm(id, t);
    if (!vm) throw new HttpError(404, `VM '${id}' not found`);
    return migrateVmTx(vm, targetHostId, actor, t);
  });
}

/** PATCH /api/vms/:id dispatcher — action = start | stop | terminate | migrate */
async function patchVm(id, body, actor, canAccess) {
  const out = await db.tx(async (t) => {
    await lockHosts(t);
    const vm = await lockVm(id, t);
    if (!vm) throw new HttpError(404, `VM '${id}' not found`);
    if (!canAccess(vm)) throw new HttpError(403, 'You do not have access to this VM');
    const action = String(body.action || '').toLowerCase();
    let result;
    if (action === 'start') {
      result = await startVmTx(vm, actor, t);
      // A rejected restart is committed (so its audit event is kept), then reported as 409.
      if (result.rejected) return { error: new HttpError(409, result.message, { code: 'RESTART_REJECTED', detail: result.detail }) };
    } else if (action === 'stop') result = await stopVmTx(vm, actor, t);
    else if (action === 'terminate') result = await terminateVmTx(vm, actor, t);
    else if (action === 'migrate') result = await migrateVmTx(vm, body.targetHostId || body.targetHost, actor, t);
    else throw new HttpError(400, "action must be one of 'start', 'stop', 'terminate', 'migrate'");
    const fresh = await getVm(id, t);
    return { action, ...result, vm: fresh };
  });
  if (out.error) throw out.error;
  return out;
}

// ---------------------------------------------------------------------------
// Metering & billing — computed ONLY from Running periods in the event log
// ---------------------------------------------------------------------------
async function getBill(tenantId, now = new Date()) {
  const tres = await Q(null, 'SELECT * FROM tenants WHERE id = $1', [tenantId]);
  if (!tres.rows.length) throw new HttpError(404, `tenant '${tenantId}' not found`);
  const tenant = rowToTenant(tres.rows[0]);

  const eres = await Q(
    null,
    `SELECT * FROM events
     WHERE tenant_id = $1 AND type IN ('vm.start', 'vm.stop', 'vm.terminate')
     ORDER BY ts ASC, seq ASC`,
    [tenantId]
  );
  const events = eres.rows;

  const open = new Map(); // vmId -> period
  const periods = [];
  for (const e of events) {
    if (e.type === 'vm.start') {
      if (open.has(e.vm_id)) continue; // defensive: ignore duplicate start
      const meta = e.meta || {};
      const p = {
        vmId: e.vm_id,
        vmName: meta.name || e.vm_name,
        vcpu: Number(meta.vcpu ?? 1),
        ramGB: Number(meta.ramGB ?? 1),
        start: new Date(e.ts),
        end: null,
        ongoing: true,
      };
      open.set(e.vm_id, p);
      periods.push(p);
    } else if (e.type === 'vm.stop' || e.type === 'vm.terminate') {
      const p = open.get(e.vm_id);
      if (p) {
        p.end = new Date(e.ts);
        p.ongoing = false;
        open.delete(e.vm_id);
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
  startVmTx, stopVmTx, terminateVmTx, migrateVmTx,
  getBill, TENANTS,
};
