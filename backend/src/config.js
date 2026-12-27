/**
 * NimbusLab — single source of truth for SYSTEM PARAMETERS.
 * Every value from page 1 of the problem statement lives here (or in env overrides).
 * The viva may ask you to change one of these and redeploy — change it here.
 */
const num = (v, fallback) => (v === undefined || v === '' ? fallback : Number(v));

const HOST_COUNT = num(process.env.HOST_COUNT, 4);
const HOST_CORES = num(process.env.HOST_CORES, 16);
const HOST_RAM_GB = num(process.env.HOST_RAM_GB, 32);
const CPU_OVERCOMMIT = num(process.env.CPU_OVERCOMMIT, 1.5);
const VCPU_PER_VHOUR = num(process.env.RATE_VCPU, 3);
const RAM_PER_GBHOUR = num(process.env.RATE_RAM, 0.5);

const config = {
  // ---- page 1 system parameters ----
  params: {
    hostCount: HOST_COUNT,
    hostCores: HOST_CORES,
    hostRamGB: HOST_RAM_GB,
    cpuOvercommit: CPU_OVERCOMMIT, // virtual vCPU per host = cores * overcommit = 24
    vcpuPerHost: Math.floor(HOST_CORES * CPU_OVERCOMMIT),
    defaultPolicy: 'best-fit', // 'best-fit' | 'first-fit'
    billing: {
      ratePerVcpuHour: VCPU_PER_VHOUR, // ₹ per vCPU-hour
      ratePerGbHour: RAM_PER_GBHOUR, // ₹ per GB-hour
      currency: 'INR',
      symbol: '₹',
    },
  },

  // ---- OS image catalogue (>= 4 required) ----
  images: [
    { id: 'ubuntu-24.04', name: 'Ubuntu 24.04 LTS', family: 'Linux', tag: 'python · docker' },
    { id: 'debian-12', name: 'Debian 12 Bookworm', family: 'Linux', tag: 'lightweight' },
    { id: 'rocky-9', name: 'Rocky Linux 9', family: 'Linux', tag: 'enterprise' },
    { id: 'windows-server-2022', name: 'Windows Server 2022', family: 'Windows', tag: 'gui · .net' },
    { id: 'fedora-40', name: 'Fedora 40 Workstation', family: 'Linux', tag: 'desktop' },
  ],

  // ---- limits ----
  limits: {
    maxVcpuPerVm: Math.floor(HOST_CORES * CPU_OVERCOMMIT),
    maxRamPerVm: HOST_RAM_GB,
    minVcpuPerVm: 1,
    minRamPerVm: 1,
  },

  // ---- bonus / simulation knobs ----
  energy: {
    hostIdleWatts: 250, // W drawn by an idle powered-on host
    hostOffWatts: 0,
  },
  autoscale: {
    tickMs: 15000,
    cooldownTicks: 2,
    scaleDownBand: 10, // scale in when avg load < threshold - band
  },
  heatmap: {
    sampleMs: 20000,
    maxSamples: 4000,
  },
  green: false, // set GREEN_MODE=true to return literal green for tests (never set in prod)

  runtime: {
    port: num(process.env.PORT, 4000),
    // Neon Postgres connection string (the Vercel ↔ Neon integration sets DATABASE_URL automatically).
    databaseUrl: process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.NEON_DATABASE_URL || '',
    jwtSecret: process.env.JWT_SECRET || 'nimbuslab-dev-secret-change-me',
    tokenTtlSec: 60 * 60 * 12,
    rollNo: process.env.ROLL_NO || 'YOUR_ROLL_NO',
    // Vercel sets VERCEL_GIT_COMMIT_SHA automatically for Git deployments; COMMIT_SHA overrides it if set.
    commit: process.env.COMMIT_SHA || process.env.VERCEL_GIT_COMMIT_SHA || 'dev',
    hfToken: process.env.HF_TOKEN || '',
    hfModel: process.env.HF_MODEL || 'meta-llama/Llama-3.1-8B-Instruct',
    // Local dev / tests only: an embedded Postgres (PGlite) when DATABASE_URL is empty outside production.
    useLocalDb: process.env.USE_LOCAL_DB === 'true' || process.env.USE_MEMORY_DB === 'true' || (!process.env.DATABASE_URL && process.env.NODE_ENV !== 'production'),
    corsOrigins: (process.env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()),
  },
};

/** Host ids are deterministic: host-1 … host-N */
const hostIds = () => Array.from({ length: config.params.hostCount }, (_, i) => `host-${i + 1}`);

module.exports = { config, hostIds };
