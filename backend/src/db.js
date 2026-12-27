/**
 * Database layer — Postgres (Neon in production, embedded PGlite for local dev/tests).
 * Nothing important is kept in process memory: every read/write goes to Postgres.
 *
 * Production:  DATABASE_URL = Neon pooled connection string (the Vercel ↔ Neon
 *              integration sets it automatically).
 * Local dev:   DATABASE_URL empty → @electric-sql/pglite (real Postgres compiled
 *              to WebAssembly, in memory, devDependency only). Never used in production.
 */
const { config } = require('./config');

let runner = null; // default executor: { query(sql, params) -> { rows, rowCount } }
let txImpl = null; // transaction helper bound to the open connection
let kind = null; // 'pg' | 'pglite'
let connectPromise = null;
let schemaPromise = null;

// ---------------------------------------------------------------------------
// Schema. All statements are idempotent; safe on every cold start.
// ---------------------------------------------------------------------------
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS hosts (
    id text PRIMARY KEY,
    name text NOT NULL,
    cores integer NOT NULL,
    ram_gb double precision NOT NULL,
    vcpu integer NOT NULL,
    state text NOT NULL DEFAULT 'on',
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS tenants (
    id text PRIMARY KEY,
    name text NOT NULL,
    dept text NOT NULL,
    contact text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY,
    username text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    role text NOT NULL,
    tenant_id text REFERENCES tenants(id),
    display_name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    id text PRIMARY KEY,
    placement_policy text NOT NULL DEFAULT 'best-fit',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz
  )`,
  `CREATE TABLE IF NOT EXISTS vms (
    id text PRIMARY KEY,
    seq bigserial NOT NULL,
    name text NOT NULL,
    tenant_id text NOT NULL REFERENCES tenants(id),
    vcpu integer NOT NULL,
    ram_gb double precision NOT NULL,
    image text NOT NULL,
    state text NOT NULL,
    host_id text REFERENCES hosts(id),
    last_host_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    stopped_at timestamptz,
    terminated_at timestamptz,
    group_id text,
    auto_created boolean NOT NULL DEFAULT false
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id text PRIMARY KEY,
    seq bigserial NOT NULL,
    ts timestamptz NOT NULL,
    type text NOT NULL,
    vm_id text,
    vm_name text,
    tenant_id text,
    host_id text,
    from_host_id text,
    to_host_id text,
    actor jsonb NOT NULL DEFAULT '{}'::jsonb,
    message text NOT NULL DEFAULT '',
    meta jsonb NOT NULL DEFAULT '{}'::jsonb
  )`,
  `CREATE TABLE IF NOT EXISTS autoscale (
    id text PRIMARY KEY,
    seq bigserial NOT NULL,
    name text NOT NULL,
    tenant_id text NOT NULL,
    image text NOT NULL,
    vcpu integer NOT NULL,
    ram_gb double precision NOT NULL,
    min_count integer NOT NULL,
    max_count integer NOT NULL,
    threshold double precision NOT NULL,
    band double precision NOT NULL,
    current_load double precision NOT NULL,
    simulate boolean NOT NULL DEFAULT true,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by text,
    last_action_at timestamptz,
    last_action text
  )`,
  `CREATE TABLE IF NOT EXISTS utilization (
    seq bigserial PRIMARY KEY,
    ts timestamptz NOT NULL,
    host_id text NOT NULL,
    cpu_pct double precision NOT NULL,
    ram_pct double precision NOT NULL,
    state text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS runtime_ticks (
    name text PRIMARY KEY,
    last_at timestamptz NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_vms_tenant ON vms (tenant_id)`,
  `CREATE INDEX IF NOT EXISTS idx_vms_host ON vms (host_id)`,
  `CREATE INDEX IF NOT EXISTS idx_vms_group ON vms (group_id)`,
  `CREATE INDEX IF NOT EXISTS idx_vms_state ON vms (state)`,
  `CREATE INDEX IF NOT EXISTS idx_events_ts ON events (ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_events_tenant_ts ON events (tenant_id, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_events_type ON events (type)`,
  `CREATE INDEX IF NOT EXISTS idx_util_ts ON utilization (ts)`,
];

const isLocalUrl = (url) => /@(localhost|127\.0\.0\.1)[:/]/.test(url) || /[?&]sslmode=disable/.test(url);

async function open() {
  const url = config.runtime.databaseUrl;
  if (url) {
    const { Pool } = require('pg');
    const pool = new Pool({
      connectionString: url,
      max: Number(process.env.PG_POOL_MAX || 3),
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 15000,
      ...(isLocalUrl(url) ? {} : { ssl: { rejectUnauthorized: false } }),
    });
    pool.on('error', (err) => console.error('[db] idle client error:', err.message));
    await pool.query('SELECT 1');
    runner = {
      query: async (sql, params = []) => {
        const r = await pool.query(sql, params);
        return { rows: r.rows, rowCount: r.rowCount ?? 0 };
      },
      end: () => pool.end(),
    };
    txImpl = async (fn) => {
      const client = await pool.connect();
      const t = {
        query: async (sql, params = []) => {
          const r = await client.query(sql, params);
          return { rows: r.rows, rowCount: r.rowCount ?? 0 };
        },
      };
      let released = false;
      try {
        await client.query('BEGIN');
        const out = await fn(t);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          // The connection is unusable (e.g. dropped by the network) — destroy it instead of reusing it.
          client.release(rollbackErr);
          released = true;
        }
        throw err;
      } finally {
        if (!released) client.release();
      }
    };
    kind = 'pg';
    return;
  }

  if (!config.runtime.useLocalDb) {
    throw new Error('DATABASE_URL is required in production');
  }

  // Local dev / test fallback only. Never reached when NODE_ENV=production without DATABASE_URL.
  const { PGlite } = require('@electric-sql/pglite');
  const pg = new PGlite();
  await pg.query('SELECT 1');
  runner = {
    query: async (sql, params = []) => {
      const r = await pg.query(sql, params);
      return { rows: r.rows, rowCount: r.rowCount ?? r.affectedRows ?? 0 };
    },
    end: () => pg.close(),
  };
  txImpl = (fn) =>
    pg.transaction(async (txn) => {
      const t = {
        query: async (sql, params = []) => {
          const r = await txn.query(sql, params);
          return { rows: r.rows, rowCount: r.rowCount ?? r.affectedRows ?? 0 };
        },
      };
      return fn(t);
    });
  kind = 'pglite';
  console.log('[db] DATABASE_URL not set — using embedded PGlite Postgres for LOCAL DEV only');
}

async function connect() {
  if (runner) return runner;
  if (!connectPromise) {
    connectPromise = open().catch((err) => {
      connectPromise = null;
      throw err;
    });
  }
  await connectPromise;
  return runner;
}

/** Run a query on the default connection, or on a transaction executor when `exec` is given. */
async function query(sql, params = [], exec = null) {
  const target = exec || (await connect());
  return target.query(sql, params);
}

/** Run `fn(t)` inside a transaction; `t.query(sql, params)` is bound to that transaction. */
async function tx(fn) {
  await connect();
  return txImpl(fn);
}

/** Create tables and indexes once per process (serialised across cold starts with an advisory lock). */
async function ensureSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await connect();
      await tx(async (t) => {
        await t.query('SELECT pg_advisory_xact_lock(424242)');
        for (const stmt of SCHEMA) await t.query(stmt);
      });
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

async function close() {
  const current = runner;
  runner = null;
  txImpl = null;
  kind = null;
  connectPromise = null;
  schemaPromise = null;
  if (current && current.end) await current.end();
}

module.exports = { connect, query, tx, close, ensureSchema, get kind() { return kind; } };
