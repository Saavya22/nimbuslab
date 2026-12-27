/**
 * Seed — idempotent. Creates hosts, tenants/users and default settings on first boot.
 * Safe to run on every cold start: inserts only what is missing, never wipes data.
 */
const { config, hostIds } = require('./config');
const db = require('./db');
const { hashPassword } = require('./auth');

const TENANTS = [
  { id: 'cse-lab', name: 'CSE Lab', dept: 'Computer Science', contact: 'cse.lab@abes.ac.in' },
  { id: 'aiml-club', name: 'AIML Club', dept: 'CSE (AI & ML)', contact: 'aiml.club@abes.ac.in' },
  { id: 'ds-research', name: 'DS Research', dept: 'CSE (Data Science)', contact: 'ds.research@abes.ac.in' },
  { id: 'campus-drive', name: 'CampusDrive Team', dept: 'CSE', contact: 'campusdrive@abes.ac.in' },
];

const USERS = [
  { username: 'admin', password: process.env.ADMIN_PASSWORD || 'admin123', role: 'admin', tenantId: null, displayName: 'Cloud Administrator' },
  { username: 'cse-lab', password: 'lab123', role: 'tenant', tenantId: 'cse-lab', displayName: 'CSE Lab' },
  { username: 'aiml-club', password: 'lab123', role: 'tenant', tenantId: 'aiml-club', displayName: 'AIML Club' },
  { username: 'ds-research', password: 'lab123', role: 'tenant', tenantId: 'ds-research', displayName: 'DS Research' },
  { username: 'campus-drive', password: 'lab123', role: 'tenant', tenantId: 'campus-drive', displayName: 'CampusDrive Team' },
];

async function seedWith(t) {
  const Q = (sql, params) => db.query(sql, params, t);
  const { hostCores, hostRamGB, cpuOvercommit } = config.params;
  const vcpu = Math.floor(hostCores * cpuOvercommit);

  // Settings singleton (placement policy persists across restarts/redeploys)
  await Q(
    `INSERT INTO settings (id, placement_policy, created_at) VALUES ('global', $1, now())
     ON CONFLICT (id) DO NOTHING`,
    [config.params.defaultPolicy]
  );

  // Tenants
  for (const tenant of TENANTS) {
    await Q(
      `INSERT INTO tenants (id, name, dept, contact, created_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (id) DO NOTHING`,
      [tenant.id, tenant.name, tenant.dept, tenant.contact]
    );
  }

  // Users — hash passwords only for accounts that do not exist yet
  const existing = new Set((await Q('SELECT username FROM users')).rows.map((r) => r.username));
  for (const u of USERS) {
    if (existing.has(u.username)) continue;
    await Q(
      `INSERT INTO users (id, username, password_hash, role, tenant_id, display_name, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (username) DO NOTHING`,
      [`u-${u.username}`, u.username, hashPassword(u.password), u.role, u.tenantId, u.displayName]
    );
  }

  // Hosts — created only if missing. Physical capacity is fixed by config.
  for (const id of hostIds()) {
    await Q(
      `INSERT INTO hosts (id, name, cores, ram_gb, vcpu, state, created_at)
       VALUES ($1, $2, $3, $4, $5, 'on', now())
       ON CONFLICT (id) DO NOTHING`,
      [id, id.replace('host-', 'Host '), hostCores, hostRamGB, vcpu]
    );
  }
  // Keep capacity in sync with config (e.g. if cores / overcommit is changed for the viva).
  await Q('UPDATE hosts SET cores = $1, ram_gb = $2, vcpu = $3', [hostCores, hostRamGB, vcpu]);
}

async function seed(exec = null) {
  if (exec) return seedWith(exec);
  return db.tx((t) => seedWith(t));
}

module.exports = { seed, TENANTS, USERS };
