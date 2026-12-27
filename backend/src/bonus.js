/**
 * Bonus features: consolidation + energy saved, auto-scaling groups,
 * host utilisation heatmap.
 */
const { config, hostIds } = require('./config');
const db = require('./db');
const { rowToVm, rowToGroup } = require('./mappers');
const E = require('./engine');

const { HttpError, fmt, newId, logEvent, getHostsWithUsage, createVm, terminateVm, powerOnHost } = E;

const Q = (text, params, exec) => db.query(text, params, exec);

// ---------------------------------------------------------------------------
// Energy helpers
// ---------------------------------------------------------------------------
async function getEnergy(exec = null) {
  const hosts = (await Q('SELECT * FROM hosts ORDER BY id', [], exec)).rows;
  const off = hosts.filter((h) => h.state === 'off');
  const on = hosts.filter((h) => h.state !== 'off');
  const watts = config.energy.hostIdleWatts;
  const now = Date.now();
  const offEvents = (
    await Q(
      `SELECT DISTINCT ON (host_id) host_id, ts FROM events
       WHERE type = 'host.power_off' AND host_id IS NOT NULL
       ORDER BY host_id, ts DESC, seq DESC`,
      [],
      exec
    )
  ).rows;
  const lastOffAt = new Map(offEvents.map((e) => [e.host_id, new Date(e.ts)]));
  let kwhSaved = 0;
  const offHosts = off.map((h) => {
    const since = lastOffAt.get(h.id) || null;
    const hoursOff = since ? (now - since.getTime()) / 3600000 : 0;
    const kwh = (watts * hoursOff) / 1000;
    kwhSaved += kwh;
    return { hostId: h.id, wattsSaved: watts, poweredOffAt: since ? since.toISOString() : null, hoursOff: Number(hoursOff.toFixed(3)), kwhSaved: Number(kwh.toFixed(4)) };
  });
  return {
    hostIdleWatts: watts,
    hostsOn: on.length,
    hostsOff: off.length,
    wattsSavedNow: off.length * watts,
    kwSavedNow: Number(((off.length * watts) / 1000).toFixed(2)),
    currentDrawWatts: on.length * watts,
    kwhSaved: Number(kwhSaved.toFixed(4)),
    offHosts,
  };
}

// ---------------------------------------------------------------------------
// Consolidation: First-Fit-Decreasing pack of active VMs, power off empty hosts
// ---------------------------------------------------------------------------
async function consolidate(actor) {
  const core = await db.tx(async (t) => {
    await Q('SELECT id FROM hosts ORDER BY id FOR UPDATE', [], t);
    const hosts = await getHostsWithUsage(t);
    const vms = (await Q("SELECT * FROM vms WHERE state IN ('Running', 'Stopped') ORDER BY seq ASC FOR UPDATE", [], t)).rows.map(rowToVm);
    const running = vms
      .filter((v) => v.state === 'Running')
      .sort((a, b) => b.ramGB - a.ramGB || b.vcpu - a.vcpu || String(a.name).localeCompare(String(b.name)));
    const stopped = vms.filter((v) => v.state === 'Stopped');
    const hostsBefore = hosts.filter((h) => h.state === 'on').map((h) => h.id);

    // bins open in host-1 … host-N order
    const bins = [];
    const assignment = new Map();
    const openBin = (h) => {
      const bin = { host: h, usedVcpu: 0, usedRam: 0, capVcpu: h.virtual.vcpu, capRam: h.virtual.ramGB, vmIds: [] };
      bins.push(bin);
      return bin;
    };
    for (const vm of running) {
      let bin = bins.find((b) => b.usedVcpu + vm.vcpu <= b.capVcpu && b.usedRam + vm.ramGB <= b.capRam);
      if (!bin) {
        if (bins.length >= hosts.length) throw new HttpError(500, 'consolidation failed: not enough hosts for running VMs');
        bin = openBin(hosts[bins.length]);
      }
      bin.usedVcpu += vm.vcpu;
      bin.usedRam += vm.ramGB;
      bin.vmIds.push(vm._id);
      assignment.set(vm._id, bin.host.id);
    }
    if (stopped.length) {
      if (!bins.length) openBin(hosts[0]);
      for (const vm of stopped) {
        // stopped VMs need no capacity: park them on the least-loaded open bin
        const bin = [...bins].sort((a, b) => a.usedRam - b.usedRam)[0];
        bin.vmIds.push(vm._id);
        assignment.set(vm._id, bin.host.id);
      }
    }

    // Apply moves
    const moves = [];
    for (const vm of [...running, ...stopped]) {
      const to = assignment.get(vm._id);
      if (!to || to === vm.hostId) continue;
      const targetHost = hosts.find((h) => h.id === to);
      if (targetHost && targetHost.state === 'off') await powerOnHost(to, actor, 'consolidation', t);
      const from = vm.hostId;
      await Q('UPDATE vms SET host_id = $1, updated_at = now() WHERE id = $2', [to, vm._id], t);
      await logEvent({
        type: 'vm.migrate', vmId: vm._id, vmName: vm.name, tenantId: vm.tenantId, fromHostId: from, toHostId: to, actor,
        message: `"${vm.name}" ${vm.state === 'Running' ? 'live-migrated' : 'moved (stopped)'} ${from} → ${to} by consolidation`,
        meta: { auto: false, reason: 'consolidation', state: vm.state, vcpu: vm.vcpu, ramGB: vm.ramGB },
      }, t);
      moves.push({ vmId: vm._id, name: vm.name, state: vm.state, from, to });
    }

    // Power off hosts left with zero VMs (running or stopped)
    const remaining = (await Q("SELECT host_id FROM vms WHERE state IN ('Running', 'Stopped')", [], t)).rows;
    const occupied = new Set(remaining.map((r) => r.host_id));
    const poweredOff = [];
    for (const h of hosts) {
      if (!occupied.has(h.id) && h.state === 'on') {
        await Q("UPDATE hosts SET state = 'off' WHERE id = $1", [h.id], t);
        await logEvent({
          type: 'host.power_off', hostId: h.id, actor,
          message: `${h.id} powered off — empty after consolidation (${config.energy.hostIdleWatts} W saved)`,
          meta: { wattsSaved: config.energy.hostIdleWatts },
        }, t);
        poweredOff.push(h.id);
      }
    }
    return { moved: moves.length, moves, poweredOff, hostsBefore: hostsBefore.length };
  });

  const after = await getHostsWithUsage();
  const energy = await getEnergy();
  return {
    ...core,
    hostsAfter: after.filter((h) => h.state === 'on').length,
    activeHosts: after.filter((h) => h.state === 'on').map((h) => h.id),
    layout: after,
    energy,
  };
}

// ---------------------------------------------------------------------------
// Auto-scaling groups
// ---------------------------------------------------------------------------
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function serializeGroup(g, members) {
  const active = members.filter((v) => v.state !== 'Terminated');
  return {
    id: g._id,
    name: g.name,
    tenantId: g.tenantId,
    image: g.image,
    vcpu: g.vcpu,
    ramGB: g.ramGB,
    minCount: g.minCount,
    maxCount: g.maxCount,
    threshold: g.threshold,
    band: g.band,
    currentLoad: g.currentLoad,
    simulate: g.simulate,
    enabled: g.enabled,
    createdAt: g.createdAt,
    lastActionAt: g.lastActionAt || null,
    lastAction: g.lastAction || null,
    count: active.length,
    runningCount: active.filter((v) => v.state === 'Running').length,
    members: active.map((v) => ({ id: v._id, name: v.name, state: v.state, hostId: v.hostId, vcpu: v.vcpu, ramGB: v.ramGB, autoCreated: v.autoCreated, createdAt: v.createdAt })),
  };
}

async function getGroupDoc(id, exec = null) {
  const r = await Q('SELECT * FROM autoscale WHERE id = $1', [id], exec);
  if (!r.rows.length) throw new HttpError(404, `auto-scaling group '${id}' not found`);
  return rowToGroup(r.rows[0]);
}

async function membersOf(groupId, exec = null) {
  const r = await Q('SELECT * FROM vms WHERE group_id = $1 ORDER BY seq ASC', [groupId], exec);
  return r.rows.map(rowToVm);
}

async function listGroups() {
  const rows = (await Q('SELECT * FROM autoscale ORDER BY seq ASC', [])).rows;
  const out = [];
  for (const row of rows) {
    const g = rowToGroup(row);
    out.push(serializeGroup(g, await membersOf(g._id)));
  }
  return out;
}

async function getGroup(id) {
  const g = await getGroupDoc(id);
  return serializeGroup(g, await membersOf(g._id));
}

async function createGroup(body, actor) {
  const name = String(body.name || '').trim();
  if (!name) throw new HttpError(400, 'name is required');
  const tenantId = body.tenantId || (actor.role === 'tenant' ? actor.tenantId : null);
  if (!tenantId) throw new HttpError(400, 'tenantId is required');
  const t = await Q('SELECT id FROM tenants WHERE id = $1', [tenantId]);
  if (!t.rows.length) throw new HttpError(400, `unknown tenant '${tenantId}'`);
  const vcpu = Number(body.vcpu);
  const ramGB = Number(body.ramGB);
  if (!Number.isInteger(vcpu) || vcpu < 1) throw new HttpError(400, 'vcpu must be a whole number of at least 1');
  if (!Number.isFinite(ramGB) || ramGB < 1) throw new HttpError(400, 'ramGB must be at least 1');
  if (!config.images.some((i) => i.id === body.image)) throw new HttpError(400, `unknown OS image '${body.image}'`);
  const minCount = Number.isInteger(Number(body.minCount)) ? Number(body.minCount) : 1;
  const maxCount = Number.isInteger(Number(body.maxCount)) ? Number(body.maxCount) : 4;
  if (minCount < 0 || maxCount < 1 || maxCount < minCount) throw new HttpError(400, 'require 0 <= minCount <= maxCount and maxCount >= 1');
  if (maxCount > 12) throw new HttpError(400, 'maxCount cannot exceed 12');
  const threshold = body.threshold === undefined ? 70 : Number(body.threshold);
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 100) throw new HttpError(400, 'threshold must be between 1 and 100');
  const band = body.band === undefined ? config.autoscale.scaleDownBand : Number(body.band);
  const currentLoad = body.load === undefined ? 35 : clamp(Number(body.load), 0, 100);
  if (!Number.isFinite(currentLoad)) throw new HttpError(400, 'load must be a number between 0 and 100');

  const group = {
    _id: newId(),
    name, tenantId, image: body.image, vcpu, ramGB,
    minCount, maxCount, threshold, band,
    currentLoad,
    simulate: body.simulate === undefined ? true : Boolean(body.simulate),
    enabled: true,
    createdAt: new Date(),
    createdBy: actor.username,
    lastActionAt: null,
    lastAction: null,
  };
  await Q(
    `INSERT INTO autoscale (id, name, tenant_id, image, vcpu, ram_gb, min_count, max_count, threshold, band, current_load, simulate, enabled, created_at, created_by, last_action_at, last_action)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, true, $13, $14, NULL, NULL)`,
    [
      group._id, group.name, group.tenantId, group.image, group.vcpu, group.ramGB, group.minCount, group.maxCount,
      group.threshold, group.band, group.currentLoad, group.simulate, group.createdAt, group.createdBy,
    ]
  );
  await logEvent({
    type: 'autoscale.group_created', tenantId, actor,
    message: `Auto-scaling group "${name}" created (${vcpu} vCPU, ${ramGB} GB, ${minCount}–${maxCount} VMs, threshold ${threshold}%)`,
    meta: { groupId: group._id },
  });
  for (let i = 1; i <= minCount; i++) await spawnMember(group, i, actor, 'initial');
  return getGroup(group._id);
}

async function spawnMember(group, index, actor, reason = 'scale_up') {
  const name = `${group.name}-${String(index).padStart(2, '0')}`;
  const res = await createVm(
    { name, tenantId: group.tenantId, vcpu: group.vcpu, ramGB: group.ramGB, image: group.image },
    { username: actor.username || 'system', role: actor.role || 'system' },
    { groupId: group._id, autoCreated: true }
  );
  if (res.rejected) {
    await logEvent({
      type: 'autoscale.scale_up_rejected', tenantId: group.tenantId, actor: { username: 'system', role: 'system' },
      message: `Auto-scale could not add a VM to "${group.name}": ${res.reason}`,
      meta: { groupId: group._id, reason: res.reason, trigger: reason },
    });
    return { ok: false, reason: res.reason };
  }
  if (reason !== 'initial') {
    await logEvent({
      type: 'autoscale.scale_up', vmId: res.vm._id, vmName: res.vm.name, tenantId: group.tenantId, hostId: res.hostId, actor: { username: 'system', role: 'system' },
      message: `Auto-scale added "${res.vm.name}" to "${group.name}" (avg CPU ${fmt(group.currentLoad)}% > ${group.threshold}%)`,
      meta: { groupId: group._id, load: group.currentLoad, threshold: group.threshold },
    });
  }
  return { ok: true, vm: res.vm };
}

async function evaluateGroup(group, { force = false } = {}) {
  if (!group.enabled) return { action: 'disabled' };
  const cooldownMs = config.autoscale.cooldownTicks * config.autoscale.tickMs;
  if (!force && group.lastActionAt && Date.now() - new Date(group.lastActionAt).getTime() < cooldownMs) {
    return { action: 'cooldown' };
  }
  const members = (await Q("SELECT * FROM vms WHERE group_id = $1 AND state IN ('Running', 'Stopped') ORDER BY seq ASC", [group._id])).rows.map(rowToVm);
  const count = members.length;
  const load = group.currentLoad;

  if (load > group.threshold && count < group.maxCount) {
    const nextIndex = members.reduce((m, v) => Math.max(m, Number((v.name.match(/-(\d+)$/) || [0, 0])[1]) || 0), 0) + 1;
    const r = await spawnMember(group, nextIndex, { username: 'system', role: 'system' }, 'scale_up');
    if (r.ok) {
      await Q('UPDATE autoscale SET last_action_at = now(), last_action = $1 WHERE id = $2', [`scale_up:${r.vm.name}`, group._id]);
      return { action: 'scale_up', vm: r.vm };
    }
    await Q('UPDATE autoscale SET last_action_at = now(), last_action = $1 WHERE id = $2', [`scale_up_rejected:${r.reason}`, group._id]);
    return { action: 'scale_up_rejected', reason: r.reason };
  }
  if (load < group.threshold - group.band && count > group.minCount) {
    // remove the newest auto-created member
    const victim = [...members].reverse().find((v) => v.autoCreated) || members[members.length - 1];
    await terminateVm(victim, { username: 'system', role: 'system' });
    await logEvent({
      type: 'autoscale.scale_down', vmId: victim._id, vmName: victim.name, tenantId: group.tenantId, actor: { username: 'system', role: 'system' },
      message: `Auto-scale removed "${victim.name}" from "${group.name}" (avg CPU ${fmt(load)}% < ${fmt(group.threshold - group.band)}%)`,
      meta: { groupId: group._id, load, threshold: group.threshold },
    });
    await Q('UPDATE autoscale SET last_action_at = now(), last_action = $1 WHERE id = $2', [`scale_down:${victim.name}`, group._id]);
    return { action: 'scale_down', vmName: victim.name };
  }
  return { action: 'noop' };
}

async function setGroupLoad(id, body) {
  const g = await getGroupDoc(id);
  const load = Number(body.load);
  if (!Number.isFinite(load) || load < 0 || load > 100) throw new HttpError(400, 'load must be a number between 0 and 100');
  const update = { current_load: load };
  if (body.simulate !== undefined) update.simulate = Boolean(body.simulate);
  else if (body.pin !== false) update.simulate = false;
  const keys = Object.keys(update);
  const sets = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
  await Q(`UPDATE autoscale SET ${sets} WHERE id = $${keys.length + 1}`, [...keys.map((k) => update[k]), id]);
  const fresh = await getGroupDoc(id);
  const result = await evaluateGroup(fresh, { force: true });
  return { group: await getGroup(id), evaluation: result };
}

async function patchGroup(id, body, actor) {
  const g = await getGroupDoc(id);
  if (actor.role === 'tenant' && g.tenantId !== actor.tenantId) throw new HttpError(403, 'You do not have access to this group');
  if (body.load !== undefined) return setGroupLoad(id, body);
  const update = {};
  for (const k of ['threshold', 'band']) {
    if (body[k] !== undefined) {
      const n = Number(body[k]);
      if (!Number.isFinite(n)) throw new HttpError(400, `${k} must be a number`);
      update[k] = n;
    }
  }
  for (const k of ['minCount', 'maxCount']) {
    if (body[k] !== undefined) {
      const n = Number(body[k]);
      if (!Number.isInteger(n) || n < 0) throw new HttpError(400, `${k} must be a whole number >= 0`);
      update[k] = n;
    }
  }
  if (body.enabled !== undefined) update.enabled = Boolean(body.enabled);
  if (body.simulate !== undefined) update.simulate = Boolean(body.simulate);
  if (update.threshold !== undefined && (update.threshold <= 0 || update.threshold > 100)) throw new HttpError(400, 'threshold must be between 1 and 100');
  if (update.minCount !== undefined || update.maxCount !== undefined) {
    const min = update.minCount ?? g.minCount;
    const max = update.maxCount ?? g.maxCount;
    if (max < min || max < 1) throw new HttpError(400, 'require minCount <= maxCount and maxCount >= 1');
  }
  const colOf = { threshold: 'threshold', band: 'band', minCount: 'min_count', maxCount: 'max_count', enabled: 'enabled', simulate: 'simulate' };
  const keys = Object.keys(update);
  if (keys.length) {
    const sets = keys.map((k, i) => `${colOf[k]} = $${i + 1}`).join(', ');
    await Q(`UPDATE autoscale SET ${sets} WHERE id = $${keys.length + 1}`, [...keys.map((k) => update[k]), id]);
  }
  return getGroup(id);
}

async function deleteGroup(id, actor) {
  const g = await getGroupDoc(id);
  if (actor.role === 'tenant' && g.tenantId !== actor.tenantId) throw new HttpError(403, 'You do not have access to this group');
  const members = (await Q("SELECT * FROM vms WHERE group_id = $1 AND state IN ('Running', 'Stopped') ORDER BY seq ASC", [id])).rows.map(rowToVm);
  for (const vm of members) await terminateVm(vm, actor);
  await Q('DELETE FROM autoscale WHERE id = $1', [id]);
  await logEvent({ type: 'autoscale.group_deleted', actor, tenantId: g.tenantId, message: `Auto-scaling group "${g.name}" deleted; ${members.length} member VM(s) terminated`, meta: { groupId: id } });
  return { deleted: true, terminated: members.length };
}

/** Background simulation tick: random-walk load for simulated groups, then evaluate. */
async function autoscaleTick() {
  const groups = (await Q('SELECT * FROM autoscale WHERE enabled = true ORDER BY seq ASC', [])).rows.map(rowToGroup);
  for (const g of groups) {
    let fresh = g;
    if (g.simulate) {
      const step = (Math.random() * 26 - 13);
      const next = Number(clamp(g.currentLoad + step, 5, 98).toFixed(1));
      await Q('UPDATE autoscale SET current_load = $1 WHERE id = $2', [next, g._id]);
      fresh = { ...g, currentLoad: next };
    }
    await evaluateGroup(fresh, { force: false });
  }
}

// ---------------------------------------------------------------------------
// Utilisation heatmap
// ---------------------------------------------------------------------------
async function recordUtilization() {
  const hosts = await getHostsWithUsage();
  if (hosts.length) {
    const ts = new Date();
    const params = [];
    const values = [];
    hosts.forEach((h, i) => {
      const b = i * 5;
      values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5})`);
      params.push(ts, h.id, h.usagePct.vcpu, h.usagePct.ram, h.state);
    });
    await Q(`INSERT INTO utilization (ts, host_id, cpu_pct, ram_pct, state) VALUES ${values.join(', ')}`, params);
  }
  const cutoff = new Date(Date.now() - 24 * 3600 * 1000);
  await Q('DELETE FROM utilization WHERE ts < $1', [cutoff]);
  const cnt = await Q('SELECT count(*)::int AS n FROM utilization', []);
  const total = Number(cnt.rows[0].n);
  if (total > config.heatmap.maxSamples) {
    const extra = total - config.heatmap.maxSamples;
    await Q('DELETE FROM utilization WHERE seq IN (SELECT seq FROM utilization ORDER BY ts ASC, seq ASC LIMIT $1)', [extra]);
  }
  return total;
}

async function getHeatmap({ bucketMinutes = 30, hours = 24 } = {}) {
  const bm = clamp(Number(bucketMinutes) || 30, 5, 360);
  const hrs = clamp(Number(hours) || 24, 1, 24);
  const now = Date.now();
  const windowMs = hrs * 3600 * 1000;
  const bucketMs = bm * 60 * 1000;
  const start = Math.floor((now - windowMs) / bucketMs) * bucketMs;
  const end = Math.floor(now / bucketMs) * bucketMs;
  const cols = [];
  for (let t = start; t <= end; t += bucketMs) {
    const d = new Date(t);
    cols.push({ start: new Date(t).toISOString(), label: `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` });
  }
  const samples = (await Q('SELECT host_id, cpu_pct, ram_pct, state, ts FROM utilization WHERE ts >= $1', [new Date(start)])).rows;
  const ids = hostIds();
  const hostRows = ids.map((id) => ({ hostId: id, cells: cols.map(() => null) }));
  const idx = new Map(ids.map((id, i) => [id, i]));
  for (const s of samples) {
    const row = idx.get(s.host_id);
    if (row === undefined) continue;
    const c = Math.floor((new Date(s.ts).getTime() - start) / bucketMs);
    if (c < 0 || c >= cols.length) continue;
    const cell = hostRows[row].cells[c] || (hostRows[row].cells[c] = { cpuSum: 0, ramSum: 0, n: 0, off: 0 });
    cell.cpuSum += s.cpu_pct;
    cell.ramSum += s.ram_pct;
    cell.n += 1;
    if (s.state === 'off') cell.off += 1;
  }
  const hosts = hostRows.map((r) => ({
    hostId: r.hostId,
    cells: r.cells.map((c) => (c ? { cpu: Number((c.cpuSum / c.n).toFixed(1)), ram: Number((c.ramSum / c.n).toFixed(1)) } : null)),
  }));
  return { bucketMinutes: bm, hours: hrs, generatedAt: new Date(now).toISOString(), columns: cols, hosts, sampleCount: samples.length };
}

module.exports = {
  getEnergy, consolidate,
  listGroups, getGroup, createGroup, patchGroup, deleteGroup, setGroupLoad, autoscaleTick,
  recordUtilization, getHeatmap,
};
