/**
 * Bootstrapping shared by the long-running local server and the Vercel
 * serverless function.
 *
 * Locally `server.js` runs background jobs on setInterval timers. On Vercel
 * there is no long-lived process, so the same jobs (utilisation heat-map
 * samples + auto-scaling ticks) are opportunistic DB-throttled ticks that run
 * during ordinary API requests. All state lives in Postgres, so any instance
 * can run them.
 */
const { config } = require('./config');
const db = require('./db');
const { seed } = require('./seed');
const B = require('./bonus');

let readyPromise = null;

async function init() {
  await db.connect();
  await db.ensureSchema();
  await seed();

  // First boot of a fresh database: record one heat-map sample straight away and
  // start the tick clocks. ON CONFLICT DO NOTHING + RETURNING makes this race-free
  // when several cold starts happen at the same time.
  const first = await db.query(
    `INSERT INTO runtime_ticks (name, last_at) VALUES ('boot', now())
     ON CONFLICT (name) DO NOTHING RETURNING name`
  );
  if (first.rows.length) {
    await B.recordUtilization();
    await db.query(
      `INSERT INTO runtime_ticks (name, last_at) VALUES ('heatmap', now()), ('autoscale', now())
       ON CONFLICT (name) DO UPDATE SET last_at = EXCLUDED.last_at`
    );
  } else {
    await db.query(
      `INSERT INTO runtime_ticks (name, last_at) VALUES ('heatmap', now()), ('autoscale', now())
       ON CONFLICT (name) DO NOTHING`
    );
  }
}

/** Connect → create tables/indexes → seed. Cached per process; retried after a failure. */
function ensureReady() {
  if (!readyPromise) {
    readyPromise = init().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

/** Atomically claim a tick if it has not run for `minIntervalMs` (single SQL statement). */
async function claimTick(name, minIntervalMs) {
  const now = new Date();
  const due = new Date(now.getTime() - minIntervalMs);
  const r = await db.query(
    `INSERT INTO runtime_ticks (name, last_at) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET last_at = EXCLUDED.last_at
     WHERE runtime_ticks.last_at <= $3
     RETURNING name`,
    [name, now, due]
  );
  return r.rows.length > 0;
}

/**
 * Serverless replacement for the background timers: run the heat-map sample
 * and/or autoscale tick only when due. Safe to call on every request — when
 * nothing is due it costs two tiny queries. Must be awaited so the work
 * finishes before the function instance is frozen.
 */
async function runOpportunisticTicks() {
  try {
    if (await claimTick('heatmap', config.heatmap.sampleMs)) {
      await B.recordUtilization();
    }
  } catch (err) {
    console.error('[heatmap]', err.message);
  }
  try {
    if (await claimTick('autoscale', config.autoscale.tickMs)) {
      await B.autoscaleTick();
    }
  } catch (err) {
    console.error('[autoscale]', err.message);
  }
}

module.exports = { ensureReady, runOpportunisticTicks };
