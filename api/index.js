/**
 * Vercel Function entry point — ONE serverless function runs the whole Express
 * API (see vercel.json → rewrites for /health and /api/*).
 *
 * Stateless by design: every request opens/uses a pooled Postgres connection
 * (Neon), creates the schema + seed data once per cold start (idempotent), runs
 * any due background ticks, then hands the request to the Express app.
 */
const path = require('path');

// Local convenience only (no-op on Vercel, where env vars come from Project Settings).
require('dotenv').config({
  path: [path.resolve(__dirname, '..', 'backend', '.env'), path.resolve(__dirname, '..', '.env')],
});

const { ensureReady, runOpportunisticTicks } = require('../backend/src/bootstrap');
const app = require('../backend/src/app');

// The rewrite destination is /api plus `__route=<original path>` (see vercel.json).
// Vercel normally forwards the original URL unchanged and just merges the rewrite's
// query parameters, but if it delivers the destination path instead, we rebuild the
// original URL from `__route`. Either way Express sees the real path + query string.
const FUNCTION_PATHS = new Set(['/api/index.js', '/api/index', '/api']);

function restoreOriginalUrl(req) {
  const raw = req.url || '/';
  const q = raw.indexOf('?');
  const pathname = q === -1 ? raw : raw.slice(0, q);
  if (!FUNCTION_PATHS.has(pathname)) return;
  if (q === -1) return;
  const params = new URLSearchParams(raw.slice(q + 1));
  const route = params.get('__route');
  if (!route || !route.startsWith('/')) return;
  params.delete('__route');
  const rest = params.toString();
  req.url = route + (rest ? `?${rest}` : '');
}

/**
 * Vercel's Node launcher may pre-read the request stream and expose a lazy
 * `req.body` getter (its "helpers"). Express's body-parser would then try to
 * read the already-consumed stream and fail with "stream is not readable".
 * When that getter is present we take the parsed body as-is and tell
 * body-parser the body is already parsed (`req._body = true`).
 * Returns true if a response was sent (malformed JSON).
 */
function useVercelParsedBody(req, res) {
  const desc = Object.getOwnPropertyDescriptor(req, 'body');
  if (!desc || typeof desc.get !== 'function') return false;
  try {
    const parsed = req.body;
    req._body = true;
    req.body = parsed === undefined ? {} : parsed;
  } catch (err) {
    res.statusCode = err.statusCode || err.status || 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Invalid JSON body' }));
    return true;
  }
  return false;
}

module.exports = async function handler(req, res) {
  try {
    await ensureReady();
  } catch (err) {
    // Never leak connection details; log them in Vercel → Logs instead.
    console.error('[nimbuslab] startup failed:', err);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Service unavailable: database connection failed' }));
    return;
  }

  restoreOriginalUrl(req);
  if (useVercelParsedBody(req, res)) return;
  await runOpportunisticTicks();
  return app(req, res);
};
