/**
 * NimbusLab REST API — Express routes.
 */
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const { config } = require('./config');
const db = require('./db');
const { rowToVm, rowToEvent, rowToTenant, rowToUser } = require('./mappers');
const { TENANTS } = require('./seed');
const { verifyPassword, signToken, attachUser, requireAuth, requireAdmin } = require('./auth');
const E = require('./engine');
const B = require('./bonus');
const AI = require('./ai');

const { HttpError } = E;

const app = express();
app.disable('x-powered-by');
app.use(cors({ origin: config.runtime.corsOrigins.includes('*') ? true : config.runtime.corsOrigins }));
app.use(express.json({ limit: '100kb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------------------------------------------------------------------------
// Public endpoints
// ---------------------------------------------------------------------------
app.get('/health', (_req, res) => {
  res.json({ roll_no: config.runtime.rollNo, problem: 1, commit: config.runtime.commit });
});

app.get('/api/meta', wrap(async (_req, res) => {
  const settings = await E.getSettings();
  res.json({
    name: 'NimbusLab',
    tagline: 'A mini IaaS console',
    params: config.params,
    images: config.images,
    limits: config.limits,
    energy: config.energy,
    placementPolicy: settings.placementPolicy,
    tenants: TENANTS.map((t) => ({ id: t.id, name: t.name, dept: t.dept })),
    demoAccounts: [
      { role: 'admin', username: 'admin', password: process.env.ADMIN_PASSWORD || 'admin123' },
      { role: 'tenant', username: 'cse-lab', password: 'lab123' },
      { role: 'tenant', username: 'aiml-club', password: 'lab123' },
    ],
    aiEnabled: Boolean(config.runtime.hfToken),
  });
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) throw new HttpError(400, 'username and password are required');
  const urow = (await db.query('SELECT * FROM users WHERE username = $1', [String(username).trim().toLowerCase()])).rows[0];
  const user = rowToUser(urow);
  if (!user || !verifyPassword(password, user.passwordHash)) throw new HttpError(401, 'Invalid username or password');
  const payload = { sub: user._id.toString(), username: user.username, role: user.role, tenantId: user.tenantId || null, displayName: user.displayName };
  res.json({ token: signToken(payload), user: payload });
}));

app.use('/api', attachUser, requireAuth);

app.get('/api/auth/me', (req, res) => res.json({ user: req.user }));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const actorOf = (req) => ({ username: req.user.username, role: req.user.role });
const isAdmin = (req) => req.user.role === 'admin';
const canAccessTenant = (req, tenantId) => isAdmin(req) || req.user.tenantId === tenantId;
function denyTenant(req, tenantId) {
  if (!canAccessTenant(req, tenantId)) throw new HttpError(403, 'You can only access your own tenant resources');
}

// ---------------------------------------------------------------------------
// Hosts + settings (admin)
// ---------------------------------------------------------------------------
app.get('/api/hosts', requireAdmin, wrap(async (_req, res) => {
  const [hosts, settings, energy] = await Promise.all([E.getHostsWithUsage(), E.getSettings(), B.getEnergy()]);
  res.json({ hosts, placementPolicy: settings.placementPolicy, energy, params: config.params });
}));

app.get('/api/settings', requireAdmin, wrap(async (_req, res) => {
  res.json({ ...(await E.getSettings()), params: config.params, limits: config.limits, images: config.images });
}));

app.patch('/api/settings', requireAdmin, wrap(async (req, res) => {
  const body = req.body || {};
  let out;
  if (body.placementPolicy !== undefined || body.policy !== undefined) {
    out = await E.setPolicy(body.placementPolicy ?? body.policy);
    await E.logEvent({ type: 'settings.policy_changed', actor: actorOf(req), message: `Placement policy switched to ${out.placementPolicy}`, meta: out });
  }
  if (!out) throw new HttpError(400, 'nothing to update (placementPolicy)');
  res.json(out);
}));

// ---------------------------------------------------------------------------
// VMs
// ---------------------------------------------------------------------------
app.get('/api/vms', wrap(async (req, res) => {
  const where = [];
  const params = [];
  let tenantFilter = null;
  if (!isAdmin(req)) tenantFilter = req.user.tenantId;
  else if (req.query.tenantId) tenantFilter = String(req.query.tenantId);
  if (tenantFilter) {
    params.push(tenantFilter);
    where.push(`tenant_id = $${params.length}`);
  }
  if (req.query.state) {
    params.push(String(req.query.state));
    where.push(`state = $${params.length}`);
  }
  const sql = `SELECT * FROM vms${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, seq DESC`;
  const vms = (await db.query(sql, params)).rows.map(rowToVm);
  res.json({ vms, count: vms.length });
}));

app.get('/api/vms/:id', wrap(async (req, res) => {
  const vm = await E.getVm(req.params.id);
  denyTenant(req, vm.tenantId);
  res.json({ vm });
}));

app.post('/api/vms', wrap(async (req, res) => {
  const b = req.body || {};
  let tenantId = b.tenant ?? b.tenantId ?? null;
  if (!isAdmin(req)) {
    if (tenantId && tenantId !== req.user.tenantId) throw new HttpError(403, 'Tenants can only create VMs for their own account');
    tenantId = req.user.tenantId;
  }
  const input = { name: b.name, tenantId, vcpu: b.vcpu ?? b.vCPU, ramGB: b.ramGB ?? b.ram ?? b.ramGb, image: b.image ?? b.osImage };
  const result = await E.createVm(input, actorOf(req));
  if (result.rejected) {
    return res.status(409).json({ error: result.reason, rejected: true, policy: result.policy, reason: result.reason, detail: result.detail });
  }
  B.recordUtilization().catch(() => {});
  res.status(201).json({ vm: result.vm, hostId: result.hostId, policy: result.policy });
}));

app.patch('/api/vms/:id', wrap(async (req, res) => {
  const b = req.body || {};
  const action = String(b.action || '').toLowerCase();
  if (action === 'migrate' && !isAdmin(req)) throw new HttpError(403, 'Only an admin can migrate a VM');
  const result = await E.patchVm(req.params.id, b, actorOf(req), (vm) => isAdmin(req) || vm.tenantId === req.user.tenantId);
  B.recordUtilization().catch(() => {});
  res.json(result);
}));

// ---------------------------------------------------------------------------
// Tenants + billing
// ---------------------------------------------------------------------------
app.get('/api/tenants', requireAdmin, wrap(async (_req, res) => {
  const tenants = (await db.query('SELECT * FROM tenants ORDER BY id')).rows.map(rowToTenant);
  const out = [];
  for (const t of tenants) {
    const bill = await E.getBill(t._id);
    const activeRes = await db.query("SELECT count(*)::int AS n FROM vms WHERE tenant_id = $1 AND state IN ('Running', 'Stopped')", [t._id]);
    const active = Number(activeRes.rows[0].n);
    out.push({ id: t._id, name: t.name, dept: t.dept, contact: t.contact, activeVms: active, billTotal: bill.total, vcpuHours: bill.usage.vcpuHours, gbHours: bill.usage.gbHours });
  }
  res.json({ tenants: out, symbol: config.params.billing.symbol });
}));

app.get('/api/tenants/:id/bill', wrap(async (req, res) => {
  denyTenant(req, req.params.id);
  const bill = await E.getBill(req.params.id);
  res.json(bill);
}));

// ---------------------------------------------------------------------------
// Event log
// ---------------------------------------------------------------------------
app.get('/api/events', wrap(async (req, res) => {
  const where = [];
  const params = [];
  let tenantFilter = null;
  if (!isAdmin(req)) tenantFilter = req.user.tenantId;
  else if (req.query.tenantId) tenantFilter = String(req.query.tenantId);
  if (tenantFilter) {
    params.push(tenantFilter);
    where.push(`tenant_id = $${params.length}`);
  }
  if (req.query.type) {
    params.push(String(req.query.type));
    where.push(`type = $${params.length}`);
  }
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
  params.push(limit);
  const sql = `SELECT * FROM events${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC, seq DESC LIMIT $${params.length}`;
  const events = (await db.query(sql, params)).rows.map(rowToEvent);
  res.json({ events, count: events.length });
}));

// ---------------------------------------------------------------------------
// Bonus: consolidation, energy, autoscale, heatmap
// ---------------------------------------------------------------------------
app.post('/api/maintenance/consolidate', requireAdmin, wrap(async (req, res) => {
  const result = await B.consolidate(actorOf(req));
  B.recordUtilization().catch(() => {});
  res.json(result);
}));

app.get('/api/energy', requireAdmin, wrap(async (_req, res) => res.json(await B.getEnergy())));

app.get('/api/autoscale/groups', wrap(async (req, res) => {
  let groups = await B.listGroups();
  if (!isAdmin(req)) groups = groups.filter((g) => g.tenantId === req.user.tenantId);
  res.json({ groups });
}));

app.post('/api/autoscale/groups', wrap(async (req, res) => {
  const b = { ...(req.body || {}) };
  if (!isAdmin(req)) {
    if (b.tenantId && b.tenantId !== req.user.tenantId) throw new HttpError(403, 'Tenants can only create groups for their own account');
    b.tenantId = req.user.tenantId;
  }
  const group = await B.createGroup(b, actorOf(req));
  res.status(201).json({ group });
}));

app.get('/api/autoscale/groups/:id', wrap(async (req, res) => {
  const group = await B.getGroup(req.params.id);
  denyTenant(req, group.tenantId);
  res.json({ group });
}));

app.patch('/api/autoscale/groups/:id', wrap(async (req, res) => {
  const result = await B.patchGroup(req.params.id, req.body || {}, req.user);
  res.json(result.group ? result : { group: result });
}));

app.delete('/api/autoscale/groups/:id', wrap(async (req, res) => {
  res.json(await B.deleteGroup(req.params.id, req.user));
}));

app.get('/api/heatmap', requireAdmin, wrap(async (req, res) => {
  const data = await B.getHeatmap({ bucketMinutes: req.query.bucketMinutes, hours: req.query.hours });
  res.json(data);
}));

// ---------------------------------------------------------------------------
// Optional AI bonus
// ---------------------------------------------------------------------------
app.post('/api/ai/interpret', wrap(async (req, res) => {
  const out = await AI.interpret((req.body || {}).prompt);
  if (out.error) throw new HttpError(400, out.error);
  res.json(out);
}));

// ---------------------------------------------------------------------------
// Static frontend. Used by the local Node server; on Vercel the frontend/ folder
// is served from the CDN (vercel.json → outputDirectory) and never reaches this app.
// ---------------------------------------------------------------------------
const frontendDir = path.resolve(__dirname, '..', '..', 'frontend');
if (fs.existsSync(frontendDir)) {
  app.use(express.static(frontendDir));
}

app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found' }));

// Error handler
app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
  // Malformed JSON: body-parser uses `type`, Vercel's request helpers use a 400 ApiError.
  if (err && (err.type === 'entity.parse.failed' || err.status === 400 || err.statusCode === 400)) {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  console.error('[error]', err);
  res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;
