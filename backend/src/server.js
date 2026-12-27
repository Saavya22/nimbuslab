/**
 * NimbusLab backend entry point for LOCAL development (and any long-running
 * Node host). Vercel does not run this file — it uses /api/index.js, which
 * shares the same Express app and bootstrap logic.
 *
 * Boots DB → schema → seed → background timers → HTTP server.
 */
const path = require('path');
require('dotenv').config({
  path: [path.resolve(__dirname, '..', '.env'), path.resolve(__dirname, '..', '..', '.env')],
});
const { config } = require('./config');
const db = require('./db');
const { ensureReady } = require('./bootstrap');
const app = require('./app');
const B = require('./bonus');

async function main() {
  await ensureReady();

  // Background jobs are opportunistic: all real state lives in Postgres.
  const heatTimer = setInterval(() => B.recordUtilization().catch((e) => console.error('[heatmap]', e.message)), config.heatmap.sampleMs);
  const autoTimer = setInterval(() => B.autoscaleTick().catch((e) => console.error('[autoscale]', e.message)), config.autoscale.tickMs);
  if (heatTimer.unref) heatTimer.unref();
  if (autoTimer.unref) autoTimer.unref();

  const server = app.listen(config.runtime.port, () => {
    console.log(`[nimbuslab] API listening on http://localhost:${config.runtime.port}`);
    console.log(`[nimbuslab] placement=${config.params.defaultPolicy} hosts=${config.params.hostCount} cores=${config.params.hostCores} ram=${config.params.hostRamGB}GB overcommit=${config.params.cpuOvercommit}`);
  });

  const shutdown = async () => {
    clearInterval(heatTimer);
    clearInterval(autoTimer);
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[nimbuslab] failed to start:', err);
  process.exit(1);
});
