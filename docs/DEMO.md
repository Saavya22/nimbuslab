# NimbusLab — demo video script & viva checklist

A 2–3 minute screen recording should hit every rubric row once. Record at 1440×900 (or 1280×720), use the **admin** account for the first two minutes and switch to a **tenant** for the last 30 seconds. Before recording, open `/health` and the live URL once: Vercel Functions scale to zero and Neon scales to zero after 5 idle minutes, so this wakes both and removes cold-start delay from the video.

## Before you hit record

1. Open the live frontend once so the login page is warm.
2. Make sure `/health` shows the commit you want evaluated.
3. Optional: start from a clean-ish state. You do not need to reset the database — the script works with existing VMs.

## The 2–3 minute run

| Time | Screen | Do / say |
|---|---|---|
| 0:00–0:15 | **Login** | "NimbusLab is a mini IaaS console. It runs on free managed layers: a static SPA on Vercel's CDN, a stateless Express API running as a Vercel Function in the same project, and Neon Postgres for all state. The function has no disk — everything survives a cold start or redeploy." Click **Use** next to `admin` / `admin123`. |
| 0:15–0:40 | **Overview** | "Four simulated hosts, 16 cores and 32 GB each, 1.5× CPU overcommit so 24 vCPU per host, RAM is never overcommitted. Best-Fit is the default policy. Here is allocated versus free capacity and recent activity." |
| 0:40–1:00 | **Hosts** | Show the host cards (physical vs virtual capacity, used/free bars, VMs on each host). Flip **First-Fit / Best-Fit** with the segment control — toast confirms the policy is persisted and logged. |
| 1:00–1:30 | **Create VM** | Use the **AI size helper** sample "a Linux machine for a Python lab of 40 students" → *Interpret request* → it fills 8 vCPU / 16 GB / Ubuntu 24.04 and shows the rationale. Pick tenant `cse-lab`, name it `python-lab-01`, submit → success banner names the host chosen by Best-Fit. Then try to over-ask: 24 vCPU / 32 GB until rejected — the error is exact: **`no host has 32 GB free RAM`** (with the largest free capacity in the detail line). |
| 1:30–1:50 | **VMs** | Stop a VM: "CPU and RAM are released, but it keeps its host slot, and billing stops." Start it again. Then open **Move** → pick another host → migrate: "Live migration only succeeds if the target has room, and it is written to the event log; billing continues without a break." |
| 1:50–2:10 | **Tenants & bills** | Show the tenant table with each bill so far. Open **View bill** for `cse-lab`: "This is rebuilt from the event log — only Running periods between `vm.start` and `vm.stop` are priced, at ₹3 per vCPU-hour plus ₹0.50 per GB-hour. Time since creation is never used." Point out the per-VM Running periods with start, end, duration and cost. |
| 2:10–2:35 | **Optimise** | Click **Consolidate & power down** → "First-Fit-Decreasing packs VMs into fewer hosts, empty hosts are marked powered off, and the panel shows kW/kWh saved." Show the **utilisation heatmap** (CPU/RAM toggle). In **Auto-scaling groups**, create a small group, click **Surge 90%** → a new VM is added from the template (or a clear rejection if the pool is full); **Calm 10%** removes it. |
| 2:35–2:50 | **Event log** | Filter by a type (e.g. `vm.migrate`) and say "Every lifecycle change, rejection, migration, policy flip and scale action is appended here." |
| 2:50–3:00 | **Logout → tenant** | Sign in as `cse-lab` → "A tenant only sees its own VMs, events and bill — enforced on the server, not just hidden in the UI." Show **My bill**. Open `/#/hosts` manually to show it bounces back to Overview. |

## Viva checklist (3 minutes, one on one)

| Likely question | Where to point | Expected answer |
|---|---|---|
| "Where are the page-1 parameters?" | `backend/src/config.js` | `config.params`: 4 hosts, 16 cores / 32 GB each, 1.5× overcommit → 24 vCPU, `best-fit` default, ₹3 + ₹0.50. `seed.js` re-syncs host virtual capacity from `config.js` at boot. |
| "Explain Best-Fit vs First-Fit." | `backend/src/engine.js` → `pickHost()` | First-Fit = first host in `host-1…host-4` order that fits free vCPU + RAM. Best-Fit = smallest normalised leftover after placement, preferring hosts already powered on. |
| "Where is the rejection message built?" | `engine.js` → `rejectionReason()` | `no host has <X> GB free RAM` (RAM first, never overcommitted) or `no host has <X> vCPU free`; logged as `vm.create.rejected`; returned as HTTP 409 `{error, rejected, policy, reason, detail}`. |
| "How does a stopped VM behave on restart?" | `engine.js` → `startVm()` | Stopped frees vCPU/RAM but keeps `hostId`. If the host no longer fits, restart auto-migrates to another host (logs `vm.start` + `vm.migrate`) or returns 409 with the reason and stays Stopped. |
| "How is the bill computed?" | `engine.js` → `getBill()` | Fold `vm.start` / `vm.stop` / `vm.terminate` events per VM; open periods priced to now; each period = vCPU × hours × 3 + GB × hours × 0.5. Migrations and stopped time add nothing. |
| "What happens when a function cold-starts or redeploys?" | `api/index.js`, `bootstrap.js`, `db.js`, `seed.js` | Vercel Functions keep no disk and no session; `api/index.js` calls `ensureReady()` once per instance: connect the `pg` pool to Neon → `CREATE TABLE IF NOT EXISTS` under `pg_advisory_xact_lock` → idempotent upserts of hosts/tenants/users/settings (never wipes data) → tick clock in `runtime_ticks`. Tokens survive because they are HMAC-signed with `JWT_SECRET`. Background jobs are opportunistic ticks claimed atomically in `runtime_ticks`. |
| "How are Vercel and Neon connected?" | `vercel.json`, `api/index.js`, `db.js` | One Vercel project serves `frontend/` from the CDN and routes `/health` + `/api/*` to `api/index.js`; Neon's pooled connection string is in the Vercel env var `DATABASE_URL` (set by the Marketplace integration or manually); `db.js` opens a small `pg` pool over TLS. No secrets in the repo. |
| "Show tenant isolation." | `app.js` (`filter.tenantId`, `denyTenant`, `requireAdmin`), `engine.js` | Tenant token pins `tenantId`; list/bill/events/autoscale queries are filtered server-side; foreign tenant bill → 403; tenant calling `migrate` → 403; admin-only routes guarded. |
| "What fails at 800 users?" | README §5 | First the Vercel Hobby function allowance (800 dashboards polling every 10 s ≈ 80 req/s ≈ 288k calls/hour: the statement's 100k calls/month go in ~21 minutes; current Hobby guidelines of 1M invocations in ~3.5 hours, plus active-CPU limits) — the Hobby team pauses, never bills. Then Neon Free 100 CU-hours / 1 GB / 5 GB egress if load never lets compute sleep, and fold-on-read bills. Writes serialise on `FOR UPDATE` host rows (correct, but a global lock); each request also runs two tiny tick-claim queries. Fix = paid Vercel allowance, less polling/caching, ticks on a scheduler, bigger Neon compute/read replica; placement is already transactional. |
| "Make a small live change." | `config.js`, Vercel env, redeploy | e.g. change `CPU_OVERCOMMIT` to `2` (48 vCPU/host) or `RATE_VCPU` to `4` in `config.js` and push → Vercel auto-deploys; or change the env var in Vercel and click **Deployments → ⋯ → Redeploy** (env changes need a new deployment). `/api/meta`, `/api/hosts`, the UI and new bills reflect it after the first request re-syncs host capacity. Or flip the placement policy on the Hosts page (no deploy needed). |

## Useful commands

```powershell
# API tests (embedded PGlite Postgres, port 4399)
cd backend
$env:TEST_PORT = '4399'
node test/api.test.js

# Local run
cd backend
npm install
npm start          # http://localhost:4000

# Check the deployed health endpoint (commit must equal git rev-parse HEAD)
curl https://YOUR-APP.vercel.app/health
```

## Common evaluator "gotchas"

- **First load after idle is slow (1–2 s).** Vercel Functions scale to zero and Neon's free compute scales to zero after 5 minutes idle; the first request wakes both and may take a little longer. Wait for the login screen — do not reload repeatedly.
- **Frontend points at the wrong API.** The single Vercel project is same-origin, so `frontend/config.js` must keep `apiBase: ''`. If this browser previously saved an old API URL with `?api=...` in localStorage, open `https://YOUR-APP.vercel.app/?api=` once to clear it (or use a fresh browser profile).
- **CORS error in the browser console.** Not expected on the single Vercel project (same origin). If you point a different frontend at this API, set `CORS_ORIGINS` in Vercel to that origin and redeploy.
- **`/health` returns 503.** `DATABASE_URL` is missing/wrong or Neon is unreachable. Fix it in Vercel → Project → Settings → Environment Variables and **Redeploy** (env changes only apply to new deployments).
- **`/health` shows `dev` or the wrong commit.** `COMMIT_SHA` env overrides `VERCEL_GIT_COMMIT_SHA`, so leave `COMMIT_SHA` unset; deploy from GitHub (not a CLI folder without Git); make sure **Enable access to System Environment Variables** is ticked in Project → Settings → Environment Variables; redeploy and check the Production deployment URL.
