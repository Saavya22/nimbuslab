/**
 * NimbusLab frontend runtime config.
 *
 * Local dev: leave apiBase empty — the Express backend serves this folder on the same origin.
 *
 * Split deployment (Vercel frontend + Render backend), pick one:
 *   a) Edit apiBase below to your Render URL and redeploy, e.g.
 *        apiBase: "https://nimbuslab-api.onrender.com"   (no trailing slash), or
 *   b) Open the deployed frontend once with ?api=https://nimbuslab-api.onrender.com
 *      — the URL is remembered in localStorage, no redeploy needed.
 */
window.NIMBUS_CONFIG = {
  apiBase: '',
};
