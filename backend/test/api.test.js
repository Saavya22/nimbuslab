/**
 * End-to-end API test suite for NimbusLab.
 * Spawns the real server against an embedded PGlite Postgres (local dev/test
 * only) and checks every must-have + bonus feature with the page-1 parameters.
 *
 * Run: npm test   (from /backend)
 */
const { spawn } = require('child_process');
const path = require('path');

const PORT = Number(process.env.TEST_PORT || 4399);
// By default the suite spawns its own server on PORT. Set TEST_EXTERNAL_BASE to run the
// same 146 checks against an already-running server (e.g. a fresh deployment or the
// Vercel handler simulator) instead.
const EXTERNAL_BASE = process.env.TEST_EXTERNAL_BASE || '';
const BASE = EXTERNAL_BASE || `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
const failures = [];

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, url, token, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, body: json };
}

async function waitForServer(proc, timeoutMs = 180000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (proc.exitCode !== null) throw new Error(`Server exited early with code ${proc.exitCode}`);
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  throw new Error('Server did not start within timeout');
}

async function main() {
  let proc = null;
  if (!EXTERNAL_BASE) {
    proc = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
      env: {
        ...process.env,
        PORT: String(PORT),
        USE_LOCAL_DB: 'true',
        DATABASE_URL: '',
        POSTGRES_URL: '',
        NEON_DATABASE_URL: '',
        NODE_ENV: 'test',
        ROLL_NO: 'TEST_ROLL_001',
        COMMIT_SHA: 'abc1234',
        JWT_SECRET: 'test-secret',
        ADMIN_PASSWORD: 'admin123',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
    proc.stderr.on('data', (d) => process.stderr.write(`[server:err] ${d}`));
  }

  try {
    if (proc) await waitForServer(proc);
    await runTests();
  } finally {
    if (proc) proc.kill();
  }

  console.log(`\n==== ${passed} passed, ${failed} failed ====`);
  if (failed) {
    for (const f of failures) console.log(`  - ${f}`);
    process.exitCode = 1;
  }
}

async function runTests() {
  let admin;
  let cse;
  let aiml;
  let ds;
  let campus;

  // ---------------------------------------------------------------- health & meta
  console.log('\n# Health & meta');
  {
    const h = await api('GET', '/health');
    check('GET /health → 200', h.status === 200);
    check('GET /health has roll_no', h.body.roll_no === 'TEST_ROLL_001', JSON.stringify(h.body));
    check('GET /health has problem 1', h.body.problem === 1);
    check('GET /health has commit', h.body.commit === 'abc1234');

    const m = await api('GET', '/api/meta');
    check('meta: 4 hosts', m.body.params.hostCount === 4);
    check('meta: 16 cores/host', m.body.params.hostCores === 16);
    check('meta: 32 GB/host', m.body.params.hostRamGB === 32);
    check('meta: overcommit 1.5 → 24 vCPU', m.body.params.cpuOvercommit === 1.5 && m.body.params.vcpuPerHost === 24);
    check('meta: best-fit default', m.body.params.defaultPolicy === 'best-fit');
    check('meta: rates ₹3/vCPU-h and ₹0.50/GB-h', m.body.params.billing.ratePerVcpuHour === 3 && m.body.params.billing.ratePerGbHour === 0.5);
    check('meta: ≥4 OS images', m.body.images.length >= 4, String(m.body.images.length));
  }

  // ---------------------------------------------------------------- auth
  console.log('\n# Auth');
  {
    const bad = await api('POST', '/api/auth/login', null, { username: 'admin', password: 'wrong' });
    check('login wrong password → 401', bad.status === 401);
    const noauth = await api('GET', '/api/vms');
    check('unauthenticated /api/vms → 401', noauth.status === 401);

    admin = (await api('POST', '/api/auth/login', null, { username: 'admin', password: 'admin123' })).body;
    cse = (await api('POST', '/api/auth/login', null, { username: 'cse-lab', password: 'lab123' })).body;
    aiml = (await api('POST', '/api/auth/login', null, { username: 'aiml-club', password: 'lab123' })).body;
    ds = (await api('POST', '/api/auth/login', null, { username: 'ds-research', password: 'lab123' })).body;
    campus = (await api('POST', '/api/auth/login', null, { username: 'campus-drive', password: 'lab123' })).body;
    check('admin login', admin.user.role === 'admin' && !!admin.token);
    check('tenant login', cse.user.role === 'tenant' && cse.user.tenantId === 'cse-lab');
    check('all demo accounts login', !!aiml.token && !!ds.token && !!campus.token);
  }

  const A = admin.token;
  const C = cse.token;
  const M = aiml.token;
  const D = ds.token;
  const CD = campus.token;

  // ---------------------------------------------------------------- hosts
  console.log('\n# Hosts dashboard');
  {
    const r = await api('GET', '/api/hosts', A);
    check('admin GET /api/hosts → 200 with 4 hosts', r.status === 200 && r.body.hosts.length === 4);
    const h = r.body.hosts[0];
    check('host physical 16 cores / 32 GB', h.physical.cores === 16 && h.physical.ramGB === 32);
    check('host virtual 24 vCPU / 32 GB', h.virtual.vcpu === 24 && h.virtual.ramGB === 32);
    check('host overcommit 1.5', h.overcommit === 1.5);
    check('host initially 24 free vCPU / 32 free RAM', r.body.hosts.every((x) => x.free.vcpu === 24 && x.free.ramGB === 32));
    check('hosts all powered on', r.body.hosts.every((x) => x.state === 'on'));
    check('policy is best-fit', r.body.placementPolicy === 'best-fit');
    const forbidden = await api('GET', '/api/hosts', C);
    check('tenant GET /api/hosts → 403', forbidden.status === 403);
  }

  // ---------------------------------------------------------------- placement policies (clean hosts)
  console.log('\n# Placement policies: best-fit vs first-fit');
  {
    // A on host-1 (4/4), B on host-1 (12/16) then migrate B → host-2.
    // Now host-1 free 20 vCPU/28 GB, host-2 free 12 vCPU/16 GB.
    const a = await api('POST', '/api/vms', A, { name: 'pol-a', tenant: 'ds-research', vcpu: 4, ram: 4, image: 'ubuntu-24.04' });
    const b = await api('POST', '/api/vms', A, { name: 'pol-b', tenant: 'ds-research', vcpu: 12, ram: 16, image: 'ubuntu-24.04' });
    check('A placed on host-1', a.status === 201 && a.body.hostId === 'host-1', JSON.stringify(a.body));
    check('B placed on host-1 (best-fit)', b.status === 201 && b.body.hostId === 'host-1', JSON.stringify(b.body));
    const mig = await api('PATCH', `/api/vms/${b.body.vm._id}`, A, { action: 'migrate', targetHostId: 'host-2' });
    check('B migrated host-1 → host-2', mig.status === 200 && mig.body.vm.hostId === 'host-2', JSON.stringify(mig.body));

    // best-fit: C 12/16 → host-2 (leaves 0) beats host-1 (leaves 8/12)
    const c = await api('POST', '/api/vms', A, { name: 'pol-c', tenant: 'ds-research', vcpu: 12, ram: 16, image: 'ubuntu-24.04' });
    check('best-fit puts C (12/16) on host-2, not host-1', c.status === 201 && c.body.hostId === 'host-2', JSON.stringify(c.body));

    // switch to first-fit → D 12/16 goes to the first host with room = host-1
    const sw = await api('PATCH', '/api/settings', A, { placementPolicy: 'first-fit' });
    check('policy switched to first-fit', sw.status === 200 && sw.body.placementPolicy === 'first-fit');
    const d = await api('POST', '/api/vms', A, { name: 'pol-d', tenant: 'ds-research', vcpu: 12, ram: 16, image: 'ubuntu-24.04' });
    check('first-fit puts D (12/16) on host-1', d.status === 201 && d.body.hostId === 'host-1', JSON.stringify(d.body));
    const sw2 = await api('PATCH', '/api/settings', A, { placementPolicy: 'best-fit' });
    check('policy switched back to best-fit', sw2.status === 200 && sw2.body.placementPolicy === 'best-fit');

    // clean up (terminate all four)
    for (const vm of [a.body.vm, b.body.vm, c.body.vm, d.body.vm]) {
      const t = await api('PATCH', `/api/vms/${vm._id}`, A, { action: 'terminate' });
      if (t.status !== 200) check(`cleanup terminate ${vm.name}`, false, JSON.stringify(t.body));
    }
    const hosts = (await api('GET', '/api/hosts', A)).body.hosts;
    check('hosts empty again after cleanup', hosts.every((h) => h.used.vcpu === 0 && h.used.ramGB === 0));
  }

  // ---------------------------------------------------------------- vCPU-only rejection (RAM still free)
  console.log('\n# Rejection reason: vCPU exhausted while RAM is free');
  {
    const hogs = [];
    for (let i = 1; i <= 8; i++) {
      const r = await api('POST', '/api/vms', A, { name: `hog-${i}`, tenant: 'ds-research', vcpu: 12, ramGB: 1, image: 'debian-12' });
      if (r.status === 201) hogs.push(r.body.vm);
    }
    check('8 hogs fill all 24 vCPU per host but only 2 GB RAM', hogs.length === 8, String(hogs.length));
    const hosts = (await api('GET', '/api/hosts', A)).body.hosts;
    check('every host: 0 vCPU free, 30 GB RAM free', hosts.every((h) => h.free.vcpu === 0 && h.free.ramGB === 30), JSON.stringify(hosts.map((h) => h.free)));
    const rejCpu = await api('POST', '/api/vms', A, { name: 'cpu-only', tenant: 'ds-research', vcpu: 1, ramGB: 4, image: 'debian-12' });
    check('rejection: exact vCPU reason', rejCpu.status === 409 && rejCpu.body.error === 'no host has 1 vCPU free', `${rejCpu.status} ${JSON.stringify(rejCpu.body)}`);
    for (const vm of hogs) await api('PATCH', `/api/vms/${vm._id}`, A, { action: 'terminate' });
    const clean = (await api('GET', '/api/hosts', A)).body.hosts;
    check('hosts empty again after vCPU test', clean.every((h) => h.used.vcpu === 0 && h.used.ramGB === 0));
  }

  // ---------------------------------------------------------------- create VM + validation + tenant isolation
  console.log('\n# Create VM, validation, tenant isolation');
  let web01;
  let api01;
  {
    const badName = await api('POST', '/api/vms', C, { name: '', vcpu: 2, ramGB: 4, image: 'ubuntu-24.04' });
    check('create without name → 400', badName.status === 400);
    const badImg = await api('POST', '/api/vms', C, { name: 'x', vcpu: 2, ramGB: 4, image: 'msdos' });
    check('create with unknown image → 400', badImg.status === 400);
    const badCpu = await api('POST', '/api/vms', C, { name: 'x', vcpu: 0, ramGB: 4, image: 'ubuntu-24.04' });
    check('create with 0 vCPU → 400', badCpu.status === 400);
    const cross = await api('POST', '/api/vms', C, { name: 'x', tenantId: 'aiml-club', vcpu: 2, ramGB: 4, image: 'ubuntu-24.04' });
    check('tenant cannot create for another tenant → 403', cross.status === 403);

    const r1 = await api('POST', '/api/vms', C, { name: 'web-01', vcpu: 4, ram: 8, image: 'ubuntu-24.04' });
    check('tenant creates web-01 → 201, Running on host-1', r1.status === 201 && r1.body.vm.state === 'Running' && r1.body.hostId === 'host-1', JSON.stringify(r1.body));
    check('create returns active policy', r1.body.policy === 'best-fit');
    web01 = r1.body.vm;

    const r2 = await api('POST', '/api/vms', M, { name: 'api-01', vcpu: 2, ramGB: 4, image: 'debian-12' });
    check('tenant aiml creates api-01 → 201 on host-1 (best-fit)', r2.status === 201 && r2.body.hostId === 'host-1', JSON.stringify(r2.body));
    api01 = r2.body.vm;

    const cseVms = (await api('GET', '/api/vms', C)).body.vms;
    const aimlVms = (await api('GET', '/api/vms', M)).body.vms;
    const adminVms = (await api('GET', '/api/vms', A)).body.vms;
    check('cse-lab sees only own VMs', cseVms.length === 1 && cseVms.every((v) => v.tenantId === 'cse-lab'));
    check('aiml-club sees only own VMs', aimlVms.length === 1 && aimlVms.every((v) => v.tenantId === 'aiml-club'));
    check('admin sees all VMs', adminVms.length >= 2 && new Set(adminVms.map((v) => v.tenantId)).size >= 2);

    const peek = await api('GET', `/api/vms/${web01._id}`, M);
    check("other tenant GET someone's VM → 403", peek.status === 403);
    const tamper = await api('PATCH', `/api/vms/${web01._id}`, M, { action: 'stop' });
    check("other tenant cannot stop someone's VM → 403", tamper.status === 403);
    const billPeek = await api('GET', '/api/tenants/cse-lab/bill', M);
    check("other tenant cannot read someone's bill → 403", billPeek.status === 403);
    const ownMigrate = await api('PATCH', `/api/vms/${web01._id}`, C, { action: 'migrate', targetHostId: 'host-2' });
    check('tenant cannot migrate (admin only) → 403', ownMigrate.status === 403);
  }

  // ---------------------------------------------------------------- live migration
  console.log('\n# Live migration');
  let mig01;
  {
    const r = await api('POST', '/api/vms', A, { name: 'mig-01', tenant: 'ds-research', vcpu: 2, ramGB: 2, image: 'rocky-9' });
    check('mig-01 created on host-1', r.status === 201 && r.body.hostId === 'host-1', JSON.stringify(r.body));
    mig01 = r.body.vm;

    const m1 = await api('PATCH', `/api/vms/${mig01._id}`, A, { action: 'migrate', targetHostId: 'host-3' });
    check('admin migrates running VM host-1 → host-3', m1.status === 200 && m1.body.vm.hostId === 'host-3' && m1.body.vm.state === 'Running', JSON.stringify(m1.body));
    const same = await api('PATCH', `/api/vms/${mig01._id}`, A, { action: 'migrate', targetHostId: 'host-3' });
    check('migrate to same host → 409', same.status === 409);
    const missing = await api('PATCH', `/api/vms/${mig01._id}`, A, { action: 'migrate', targetHostId: 'host-9' });
    check('migrate to unknown host → 404', missing.status === 404);
    const noTarget = await api('PATCH', `/api/vms/${mig01._id}`, A, { action: 'migrate' });
    check('migrate without target → 400', noTarget.status === 400);
    const evs = (await api('GET', '/api/events?type=vm.migrate', A)).body.events;
    check('migration written to event log', evs.some((e) => e.vmId === mig01._id && e.fromHostId === 'host-1' && e.toHostId === 'host-3'));

    const stop = await api('PATCH', `/api/vms/${mig01._id}`, A, { action: 'stop' });
    const migStopped = await api('PATCH', `/api/vms/${mig01._id}`, A, { action: 'migrate', targetHostId: 'host-2' });
    check('cannot migrate a stopped VM → 409', stop.status === 200 && migStopped.status === 409, JSON.stringify(migStopped.body));
    await api('PATCH', `/api/vms/${mig01._id}`, A, { action: 'terminate' });
  }

  // ---------------------------------------------------------------- stop / start / billing
  console.log('\n# Lifecycle + metering & billing');
  {
    const stop = await api('PATCH', `/api/vms/${web01._id}`, C, { action: 'stop' });
    check('web-01 stop → Stopped, stays on host-1', stop.status === 200 && stop.body.vm.state === 'Stopped' && stop.body.vm.hostId === 'host-1', JSON.stringify(stop.body));
    const hosts = (await api('GET', '/api/hosts', A)).body.hosts;
    const h1 = hosts.find((h) => h.id === 'host-1');
    check('stopped VM frees CPU and RAM on host-1', h1.used.vcpu === 2 && h1.used.ramGB === 4, JSON.stringify(h1.used));
    check('host-1 still lists the stopped VM', h1.vms.some((v) => v.id === web01._id && v.state === 'Stopped'));

    const b1 = (await api('GET', '/api/tenants/cse-lab/bill', C)).body;
    await sleep(1300);
    const b2 = (await api('GET', '/api/tenants/cse-lab/bill', C)).body;
    check('bill does not grow while VM is stopped', Math.abs(b2.totalExact - b1.totalExact) < 0.0005, `${b1.totalExact} → ${b2.totalExact}`);
    check('stopped period is closed (not ongoing)', b2.vms[0].periods.length === 1 && b2.vms[0].periods[0].ongoing === false);
    const closedSecs = b2.vms[0].periods[0].seconds;
    await sleep(400);
    const b3 = (await api('GET', '/api/tenants/cse-lab/bill', C)).body;
    check('closed period length is frozen while stopped', Math.abs(b3.vms[0].periods[0].seconds - closedSecs) < 0.001);

    const dupStop = await api('PATCH', `/api/vms/${web01._id}`, C, { action: 'stop' });
    check('stopping an already stopped VM → 409', dupStop.status === 409);

    const start = await api('PATCH', `/api/vms/${web01._id}`, C, { action: 'start' });
    check('web-01 restart on own host (fits) → Running, migrated false', start.status === 200 && start.body.vm.state === 'Running' && start.body.migrated === false, JSON.stringify(start.body));
    await sleep(700);
    const bill = (await api('GET', '/api/tenants/cse-lab/bill', C)).body;
    const vmBill = bill.vms.find((v) => v.vmId === web01._id);
    check('bill has two Running periods for web-01', vmBill && vmBill.periods.length === 2, JSON.stringify(vmBill && vmBill.periods.length));
    check('second period is ongoing', vmBill.periods.some((p) => p.ongoing === true) && vmBill.periods.some((p) => p.ongoing === false));
    check('bill total > 0', bill.totalExact > 0, String(bill.totalExact));
    // Verify arithmetic on every period: cost = hours * vcpu * 3 + hours * ram * 0.5
    const periodMathOk = bill.vms.every((v) => v.periods.every((p) => {
      const exp = p.hours * v.vcpu * 3 + p.hours * v.ramGB * 0.5;
      return Math.abs(exp - p.cost) < 0.002;
    }));
    check('period cost = hours×vCPU×₹3 + hours×GB×₹0.50', periodMathOk);
    const sumCosts = bill.vms.reduce((s, v) => s + v.periods.reduce((a, p) => a + p.cost, 0), 0);
    check('bill total equals sum of period costs', Math.abs(sumCosts - bill.totalExact) < 0.01, `${sumCosts} vs ${bill.totalExact}`);
    const expectedVcpuHours = bill.vms.reduce((s, v) => s + v.periods.reduce((a, p) => a + p.hours * v.vcpu, 0), 0);
    check('usage vcpuHours matches periods', Math.abs(expectedVcpuHours - bill.usage.vcpuHours) < 0.01);
    check('bill exposes rate & currency', bill.rates.perVcpuHour === 3 && bill.rates.perGbHour === 0.5 && bill.rates.symbol === '₹');

    // terminate → frees everything and closes the running period
    const term = await api('PATCH', `/api/vms/${web01._id}`, C, { action: 'terminate' });
    check('web-01 terminate → Terminated, host cleared', term.status === 200 && term.body.vm.state === 'Terminated' && term.body.vm.hostId === null);
    const billAfter = (await api('GET', '/api/tenants/cse-lab/bill', C)).body;
    const vmAfter = billAfter.vms.find((v) => v.vmId === web01._id);
    check('terminate closes the open Running period', vmAfter.periods.every((p) => p.ongoing === false) && vmAfter.periods.length === 2);
    await sleep(500);
    const billLater = (await api('GET', '/api/tenants/cse-lab/bill', C)).body;
    check('terminated VM bill is frozen', Math.abs(billLater.totalExact - billAfter.totalExact) < 0.0005);
    const restartDead = await api('PATCH', `/api/vms/${web01._id}`, C, { action: 'start' });
    check('terminated VM cannot start → 409', restartDead.status === 409);
    const termAgain = await api('PATCH', `/api/vms/${web01._id}`, C, { action: 'terminate' });
    check('terminated VM cannot terminate again → 409', termAgain.status === 409);

    // cleanup api-01 so hosts are empty for the capacity scenario
    await api('PATCH', `/api/vms/${api01._id}`, M, { action: 'terminate' });
  }

  // ---------------------------------------------------------------- capacity scenario
  console.log('\n# Capacity, auto-migration on restart, exact rejection reasons');
  {
    const mk = async (name, vcpu, ramGB) => api('POST', '/api/vms', A, { name, tenant: 'campus-drive', vcpu, ramGB, image: 'ubuntu-24.04' });
    const big = await mk('big', 24, 32);
    check('big (24 vCPU, 32 GB) fits only host-1', big.status === 201 && big.body.hostId === 'host-1', JSON.stringify(big.body));
    const bigId = big.body.vm._id;
    const st = await api('PATCH', `/api/vms/${bigId}`, A, { action: 'stop' });
    check('big stopped, stays on host-1', st.status === 200 && st.body.vm.hostId === 'host-1');
    const b1 = await mk('b1', 12, 16);
    const b2 = await mk('b2', 12, 16);
    check('b1 and b2 fill host-1 (best-fit)', b1.body.hostId === 'host-1' && b2.body.hostId === 'host-1', `${b1.body.hostId}, ${b2.body.hostId}`);

    const bigStart = await api('PATCH', `/api/vms/${bigId}`, A, { action: 'start' });
    check('restart with full own host auto-migrates to host-2', bigStart.status === 200 && bigStart.body.migrated === true && bigStart.body.vm.hostId === 'host-2' && bigStart.body.vm.state === 'Running', JSON.stringify(bigStart.body));
    const evs = (await api('GET', '/api/events?type=vm.migrate&limit=20', A)).body.events;
    check('auto-migration logged with auto flag', evs.some((e) => e.vmId === bigId && e.meta.auto === true && e.fromHostId === 'host-1' && e.toHostId === 'host-2'));

    const c1 = await mk('c1', 12, 16);
    const c2 = await mk('c2', 12, 16);
    const c3 = await mk('c3', 12, 16);
    const c4 = await mk('c4', 12, 16);
    check('c1,c2 land on host-3', c1.body.hostId === 'host-3' && c2.body.hostId === 'host-3', `${c1.body.hostId}, ${c2.body.hostId}`);
    check('c3,c4 land on host-4', c3.body.hostId === 'host-4' && c4.body.hostId === 'host-4', `${c3.body.hostId}, ${c4.body.hostId}`);

    // 8 running VMs, 24 vCPU/32 GB each host → completely full
    const hosts = (await api('GET', '/api/hosts', A)).body.hosts;
    check('all four hosts 100% full', hosts.every((h) => h.free.vcpu === 0 && h.free.ramGB === 0 && h.usagePct.vcpu === 100 && h.usagePct.ram === 100));

    const rej1 = await mk('c5', 4, 12);
    check('rejection: exact RAM reason (spec example)', rej1.status === 409 && rej1.body.error === 'no host has 12 GB free RAM', `${rej1.status} ${JSON.stringify(rej1.body)}`);
    check('rejection carries extra detail (vCPU + capacity)', /4 vCPU free/.test(rej1.body.detail || '') && /largest free capacity/.test(rej1.body.detail || ''), rej1.body.detail);
    const rej2 = await mk('c6', 2, 1);
    check('rejection when both full: RAM reason first, detail notes vCPU', rej2.status === 409 && rej2.body.error === 'no host has 1 GB free RAM' && /2 vCPU free/.test(rej2.body.detail || ''), `${rej2.body.error} | ${rej2.body.detail}`);
    const rejEv = (await api('GET', '/api/events?type=vm.create.rejected', A)).body.events;
    check('rejected creates are logged', rejEv.length >= 3);

    // restart rejection: free host-2, refill it with e1/e2, then try to restart big
    await api('PATCH', `/api/vms/${bigId}`, A, { action: 'stop' });
    const e1 = await mk('e1', 12, 16);
    const e2 = await mk('e2', 12, 16);
    check('e1,e2 fill host-2 after big stops', e1.body.hostId === 'host-2' && e2.body.hostId === 'host-2', `${e1.body.hostId}, ${e2.body.hostId}`);

    const rejStart = await api('PATCH', `/api/vms/${bigId}`, A, { action: 'start' });
    check('restart rejected when no host fits → 409', rejStart.status === 409, `${rejStart.status} ${JSON.stringify(rejStart.body)}`);
    check('restart rejection explains why', /cannot restart "big"/.test(rejStart.body.error || '') && /no host has 32 GB free RAM/.test(rejStart.body.error || '') && /24 vCPU free/.test(rejStart.body.detail || ''), `${rejStart.body.error} | ${rejStart.body.detail}`);
    const stillStopped = (await api('GET', `/api/vms/${bigId}`, A)).body.vm;
    check('rejected VM stays Stopped on host-2', stillStopped.state === 'Stopped' && stillStopped.hostId === 'host-2');
    const rejEv2 = (await api('GET', '/api/events?type=vm.start.rejected', A)).body.events;
    check('rejected restart is logged', rejEv2.some((e) => e.vmId === bigId));

    // migrate to a full target
    const migFull = await api('PATCH', `/api/vms/${b1.body.vm._id}`, A, { action: 'migrate', targetHostId: 'host-2' });
    check('migrate to full host → 409 with target reason', migFull.status === 409 && /target host-2 has only 0 GB free RAM; 16 GB required/.test(migFull.body.error || ''), `${migFull.status} ${JSON.stringify(migFull.body)}`);

    // cleanup e1,e2 and c3,c4 → leaves: host-1 [b1,b2], host-2 [big stopped], host-3 [c1,c2], host-4 empty
    for (const vm of [e1.body.vm, e2.body.vm, c3.body.vm, c4.body.vm]) {
      await api('PATCH', `/api/vms/${vm._id}`, A, { action: 'terminate' });
    }

    // ---------------------------------------------------------------- consolidation (bonus)
    console.log('\n# Bonus: consolidation + energy saved');
    const con = await api('POST', '/api/maintenance/consolidate', A);
    check('consolidate → 200', con.status === 200, JSON.stringify(con.body).slice(0, 200));
    check('consolidate moves 3 VMs (big + c1 + c2)', con.body.moved === 3, String(con.body.moved));
    check('consolidate powers off host-3 and host-4', eq(con.body.poweredOff, ['host-3', 'host-4']), JSON.stringify(con.body.poweredOff));
    check('active hosts drop 4 → 2', con.body.hostsBefore === 4 && con.body.hostsAfter === 2);
    check('energy: 500 W / 0.5 kW saved now', con.body.energy.wattsSavedNow === 500 && con.body.energy.kwSavedNow === 0.5, JSON.stringify(con.body.energy));
    const afterCon = (await api('GET', '/api/hosts', A)).body.hosts;
    const byId = Object.fromEntries(afterCon.map((h) => [h.id, h]));
    check('host-1 holds b1, b2 and stopped big', byId['host-1'].runningCount === 2 && byId['host-1'].stoppedCount === 1 && byId['host-1'].vms.some((v) => v.id === bigId));
    check('host-2 holds c1, c2', byId['host-2'].runningCount === 2 && byId['host-2'].vms.every((v) => v.state === 'Running'));
    check('host-3, host-4 marked powered off', byId['host-3'].state === 'off' && byId['host-4'].state === 'off');
    const en = (await api('GET', '/api/energy', A)).body;
    check('GET /api/energy reports 2 hosts off', en.hostsOff === 2 && en.wattsSavedNow === 500);
    const offEv = (await api('GET', '/api/events?type=host.power_off', A)).body.events;
    check('power-off events logged', offEv.length === 2);

    // new VM must wake a powered-off host when on hosts are full
    const wake = await mk('wake-01', 2, 4);
    check('VM creation wakes powered-off host-3 when needed', wake.status === 201 && wake.body.hostId === 'host-3', JSON.stringify(wake.body));
    const wakeEv = (await api('GET', '/api/events?type=host.power_on', A)).body.events;
    check('power-on event logged', wakeEv.some((e) => e.hostId === 'host-3'));

    // restart big: host-1 full, host-2 full, host-3 has 2/4 used (not enough for 24 vCPU) → auto-migrate to host-4 (off → powered on)
    const bigStart2 = await api('PATCH', `/api/vms/${bigId}`, A, { action: 'start' });
    check('restart auto-migrates stopped VM to host-4 and powers it on', bigStart2.status === 200 && bigStart2.body.migrated === true && bigStart2.body.vm.hostId === 'host-4', JSON.stringify(bigStart2.body));
    const h4 = (await api('GET', '/api/hosts', A)).body.hosts.find((h) => h.id === 'host-4');
    check('host-4 is back on with big running', h4.state === 'on' && h4.used.vcpu === 24 && h4.used.ramGB === 32);
  }

  // ---------------------------------------------------------------- autoscale (bonus)
  console.log('\n# Bonus: auto-scaling group');
  {
    // capacity right now: host-1 full, host-2 full, host-3 used 2/4 (wake-01), host-4 full
    const created = await api('POST', '/api/autoscale/groups', A, { name: 'web', tenantId: 'aiml-club', image: 'ubuntu-24.04', vcpu: 2, ramGB: 4, minCount: 1, maxCount: 3, threshold: 70, load: 40, simulate: false });
    check('create autoscale group → 201, 1 initial VM', created.status === 201 && created.body.group.count === 1, JSON.stringify(created.body).slice(0, 300));
    const gid = created.body.group.id;
    check('initial member placed on host-3', created.body.group.members[0].hostId === 'host-3');

    const up1 = await api('PATCH', `/api/autoscale/groups/${gid}`, A, { load: 85 });
    check('load 85% > 70% → scale up to 2', up1.status === 200 && up1.body.group.count === 2 && up1.body.evaluation.action === 'scale_up', JSON.stringify(up1.body.evaluation));
    const up2 = await api('PATCH', `/api/autoscale/groups/${gid}`, A, { load: 90 });
    check('load 90% → scale up to 3 (max)', up2.status === 200 && up2.body.group.count === 3, JSON.stringify(up2.body.evaluation));
    const cap = await api('PATCH', `/api/autoscale/groups/${gid}`, A, { load: 95 });
    check('at maxCount → no further scale up', cap.status === 200 && cap.body.group.count === 3 && cap.body.evaluation.action === 'noop', JSON.stringify(cap.body.evaluation));
    const down = await api('PATCH', `/api/autoscale/groups/${gid}`, A, { load: 10 });
    check('load 10% < 60% → scale down to 2', down.status === 200 && down.body.group.count === 2 && down.body.evaluation.action === 'scale_down', JSON.stringify(down.body.evaluation));

    const evs = (await api('GET', '/api/events?limit=300', A)).body.events;
    check('autoscale events logged', evs.some((e) => e.type === 'autoscale.scale_up') && evs.some((e) => e.type === 'autoscale.scale_down'));

    // tenant isolation for groups
    const aimlGroups = (await api('GET', '/api/autoscale/groups', M)).body.groups;
    const cseGroups = (await api('GET', '/api/autoscale/groups', C)).body.groups;
    check('owning tenant sees the group', aimlGroups.length === 1 && aimlGroups[0].id === gid);
    check('other tenant does not see the group', cseGroups.length === 0);
    const steal = await api('PATCH', `/api/autoscale/groups/${gid}`, C, { load: 99 });
    check("other tenant cannot drive someone's group → 403", steal.status === 403);

    const del = await api('DELETE', `/api/autoscale/groups/${gid}`, A);
    check('delete group terminates its members', del.status === 200 && del.body.deleted === true && del.body.terminated === 2, JSON.stringify(del.body));

    // validation
    const badG = await api('POST', '/api/autoscale/groups', A, { name: 'bad', tenantId: 'aiml-club', image: 'ubuntu-24.04', vcpu: 2, ramGB: 4, minCount: 5, maxCount: 2 });
    check('autoscale group min>max → 400', badG.status === 400);
  }

  // ---------------------------------------------------------------- heatmap (bonus)
  console.log('\n# Bonus: utilisation heatmap');
  {
    const hm = await api('GET', '/api/heatmap?bucketMinutes=30&hours=24', A);
    check('GET /api/heatmap → 200 with 4 host rows', hm.status === 200 && hm.body.hosts.length === 4);
    check('heatmap has time columns', Array.isArray(hm.body.columns) && hm.body.columns.length > 0);
    const cells = hm.body.hosts.flatMap((h) => h.cells).filter(Boolean);
    check('heatmap contains utilisation cells', cells.length > 0 && hm.body.sampleCount > 0, `cells=${cells.length} samples=${hm.body.sampleCount}`);
    const tenantHm = await api('GET', '/api/heatmap', C);
    check('tenant cannot read heatmap → 403', tenantHm.status === 403);
  }

  // ---------------------------------------------------------------- AI bonus
  console.log('\n# Bonus: plain-English VM sizing');
  {
    const ai = await api('POST', '/api/ai/interpret', C, { prompt: 'a Linux machine for a Python lab of 40 students' });
    check('AI interpret → 200', ai.status === 200, JSON.stringify(ai.body));
    check('40-student Python lab → 8 vCPU / 16 GB / Ubuntu', ai.body.vcpu === 8 && ai.body.ramGB === 16 && ai.body.image === 'ubuntu-24.04', JSON.stringify(ai.body));
    check('AI result states its source', ['heuristic', 'huggingface'].includes(ai.body.source));
    const win = await api('POST', '/api/ai/interpret', A, { prompt: 'a small Windows server for a .NET project with 4 students' });
    check('Windows request → Windows Server 2022', win.body.image === 'windows-server-2022', JSON.stringify(win.body));
    const empty = await api('POST', '/api/ai/interpret', A, { prompt: '  ' });
    check('empty AI prompt → 400', empty.status === 400);
  }

  // ---------------------------------------------------------------- admin views
  console.log('\n# Admin tenants, events');
  {
    const t = await api('GET', '/api/tenants', A);
    check('admin gets 4 tenants with bills', t.status === 200 && t.body.tenants.length === 4 && t.body.tenants.every((x) => typeof x.billTotal === 'number'));
    const cd = t.body.tenants.find((x) => x.id === 'campus-drive');
    check('campus-drive bill > 0 and grows with running VMs', cd.billTotal > 0 && cd.activeVms >= 1, JSON.stringify(cd));
    const evs = await api('GET', '/api/events?limit=500', A);
    const types = new Set(evs.body.events.map((e) => e.type));
    for (const need of ['vm.create', 'vm.start', 'vm.stop', 'vm.terminate', 'vm.migrate', 'vm.create.rejected', 'vm.start.rejected', 'settings.policy_changed', 'host.power_off', 'host.power_on', 'autoscale.scale_up']) {
      check(`event log contains ${need}`, types.has(need));
    }
    const tenantEv = await api('GET', '/api/events?limit=500', C);
    check('tenant event feed is scoped to own tenant', tenantEv.body.events.every((e) => e.tenantId === 'cse-lab'));
    const unknown = await api('GET', '/api/tenants/nope/bill', A);
    check('unknown tenant bill → 404', unknown.status === 404);
    const api404 = await api('GET', '/api/nope', A);
    check('unknown API route → 404 JSON', api404.status === 404 && /not found/i.test(api404.body.error || ''));
  }
}

main().catch((err) => {
  console.error('TEST RUNNER ERROR', err);
  process.exitCode = 1;
});
