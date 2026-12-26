/**
 * Seed — idempotent. Creates hosts, tenants/users and default settings on first boot.
 * Safe to run on every start (upserts only what is missing, never wipes data).
 */
const { config, hostIds } = require('./config');
const { col } = require('./db');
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

async function seed() {
  const { hostCount, hostCores, hostRamGB, cpuOvercommit } = config.params;

  // Settings singleton (placement policy persists across restarts/redeploys)
  await col('settings').updateOne(
    { _id: 'global' },
    { $setOnInsert: { placementPolicy: config.params.defaultPolicy, createdAt: new Date() } },
    { upsert: true }
  );

  // Tenants
  for (const t of TENANTS) {
    await col('tenants').updateOne({ _id: t.id }, { $setOnInsert: { ...t, createdAt: new Date() } }, { upsert: true });
  }

  // Users
  for (const u of USERS) {
    const exists = await col('users').findOne({ username: u.username });
    if (!exists) {
      await col('users').insertOne({
        username: u.username,
        passwordHash: hashPassword(u.password),
        role: u.role,
        tenantId: u.tenantId,
        displayName: u.displayName,
        createdAt: new Date(),
      });
    }
  }

  // Hosts — created only if missing. Physical capacity is fixed by config.
  for (const id of hostIds()) {
    await col('hosts').updateOne(
      { _id: id },
      {
        $setOnInsert: {
          _id: id,
          name: id.replace('host-', 'Host '),
          cores: hostCores,
          ramGB: hostRamGB,
          vcpu: Math.floor(hostCores * cpuOvercommit),
          state: 'on',
          createdAt: new Date(),
        },
      },
      { upsert: true }
    );
  }
  // Keep virtual capacity in sync with config (e.g. if overcommit is changed for the viva).
  await col('hosts').updateMany({}, { $set: { cores: hostCores, ramGB: hostRamGB, vcpu: Math.floor(hostCores * cpuOvercommit) } });
}

module.exports = { seed, TENANTS };
