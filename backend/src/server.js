/**
 * NimbusLab backend entry point.
 * Boots DB → indexes → seed → background jobs → HTTP server.
 */
require('dotenv').config();
const { config } = require('./config');
const db = require('./db');
const { seed } = require('./seed');
const app = require('./app');
const B = require('./bonus');

async function main() {
  await db.connect();
  await db.ensureIndexes();
  await seed();
  await B.recordUtilization().catch(() => {});

  // Background jobs are opportunistic: all real state lives in MongoDB.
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
