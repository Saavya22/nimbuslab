/**
 * NimbusLab frontend runtime config.
 *
 * Same-origin deployment (default): leave apiBase empty.
 *   - Local dev: the Express server (backend/src/server.js) serves this folder and
 *     the API on http://localhost:4000.
 *   - Vercel: the static frontend/ folder and the serverless API (/api/*, /health)
 *     live on the same Vercel domain, so the page calls "/api/..." directly.
 *
 * Optional override (e.g. a separate API deployment):
 *   a) Edit apiBase below to the API origin (no trailing slash), or
 *   b) Open the site once with ?api=https://your-api.example.com
 *      — the URL is remembered in localStorage, no redeploy needed.
 */
window.NIMBUS_CONFIG = {
  apiBase: '',
};
