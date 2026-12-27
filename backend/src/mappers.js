/**
 * Postgres row → API object mappers.
 * Keeps the JSON shapes the frontend and tests expect (_id, camelCase fields).
 */

const json = (v, fallback) => {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') {
    try { return JSON.parse(v); } catch { return fallback; }
  }
  return v;
};

function rowToVm(r) {
  if (!r) return null;
  const vm = {
    _id: r.id,
    name: r.name,
    tenantId: r.tenant_id,
    vcpu: Number(r.vcpu),
    ramGB: Number(r.ram_gb),
    image: r.image,
    state: r.state,
    hostId: r.host_id ?? null,
    createdAt: r.created_at,
    createdBy: r.created_by,
    updatedAt: r.updated_at,
    stoppedAt: r.stopped_at ?? null,
    terminatedAt: r.terminated_at ?? null,
    groupId: r.group_id ?? null,
    autoCreated: Boolean(r.auto_created),
  };
  if (r.last_host_id) vm.lastHostId = r.last_host_id;
  return vm;
}

function rowToEvent(r) {
  return {
    _id: r.id,
    ts: r.ts,
    type: r.type,
    vmId: r.vm_id ?? null,
    vmName: r.vm_name ?? null,
    tenantId: r.tenant_id ?? null,
    hostId: r.host_id ?? null,
    fromHostId: r.from_host_id ?? null,
    toHostId: r.to_host_id ?? null,
    actor: json(r.actor, {}),
    message: r.message || '',
    meta: json(r.meta, {}),
  };
}

function rowToHost(r) {
  return {
    _id: r.id,
    name: r.name,
    cores: Number(r.cores),
    ramGB: Number(r.ram_gb),
    vcpu: Number(r.vcpu),
    state: r.state,
    createdAt: r.created_at,
  };
}

function rowToTenant(r) {
  return {
    _id: r.id,
    name: r.name,
    dept: r.dept,
    contact: r.contact,
    createdAt: r.created_at,
  };
}

function rowToUser(r) {
  if (!r) return null;
  return {
    _id: r.id,
    username: r.username,
    passwordHash: r.password_hash,
    role: r.role,
    tenantId: r.tenant_id ?? null,
    displayName: r.display_name,
    createdAt: r.created_at,
  };
}

function rowToGroup(r) {
  return {
    _id: r.id,
    name: r.name,
    tenantId: r.tenant_id,
    image: r.image,
    vcpu: Number(r.vcpu),
    ramGB: Number(r.ram_gb),
    minCount: Number(r.min_count),
    maxCount: Number(r.max_count),
    threshold: Number(r.threshold),
    band: Number(r.band),
    currentLoad: Number(r.current_load),
    simulate: Boolean(r.simulate),
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
    createdBy: r.created_by,
    lastActionAt: r.last_action_at ?? null,
    lastAction: r.last_action ?? null,
  };
}

module.exports = { rowToVm, rowToEvent, rowToHost, rowToTenant, rowToUser, rowToGroup };
