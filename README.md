# NimbusLab — Mini IaaS Console

> Cloud Hackathon 2026 · Fundamental Cloud Computing (25VA302) · Problem 1

---

## 1. Project overview

| | |
|---|---|
| **Project name** | NimbusLab — Mini IaaS Console |
| **Student** | **[Your Full Name]** |
| **University roll number** | **[Your Roll Number]** |
| **Problem chosen** | **Problem 1 — NimbusLab** (a mini IaaS console) |
| **Summary (15 words)** | NimbusLab is a mini IaaS console: request, place, migrate, meter and bill simulated lab VMs. |

NimbusLab behaves like a small IaaS provider for the ABES computer centre: students and clubs (tenants) ask for virtual machines, the system places them on a pool of four simulated physical hosts, tracks each VM through **Running → Stopped → Terminated**, lets the admin live-migrate VMs, and bills every tenant from an append-only event log. Hosts, VMs and bills are simulated as data — no real hypervisor runs and no real money is charged — but the console itself is genuinely deployed on the cloud: a static SPA and a stateless serverless API on **Vercel**, with all state in **Neon Postgres** (serverless Postgres), so a restart, cold start or redeploy loses nothing.

**What is implemented**

| Requirement | Where it lives | Status |
|---|---|---|
| Host dashboard — physical capacity, virtual capacity after 1.5× CPU overcommit, live used/free | Overview + Hosts pages, `GET /api/hosts` | ✅ |
| Create VM — name, tenant, vCPU, RAM, OS image (5 images), placed by active policy, rejected with the exact reason (`no host has 12 GB free RAM`) | Create VM page, `POST /api/vms` | ✅ |
| VM lifecycle — Running / Stopped / Terminated; Stopped frees CPU + RAM but keeps its host slot; restart on a full host auto-migrates or is rejected with the reason | VMs page, `PATCH /api/vms/:id` | ✅ |
| Live migration — admin only, target must have room, every move is logged | Hosts / VMs → *Move* modal, `PATCH /api/vms/:id {action:"migrate"}` | ✅ |
| Tenant isolation — a tenant sees only its own VMs, events and bill; admin sees everything | Server-side `tenantId` scoping + UI | ✅ |
| Metering & billing — rebuilt from `vm.start` / `vm.stop` events (Running periods only, never time since creation) | Bill page, Tenants page, `GET /api/tenants/:id/bill` | ✅ |
| Persistent state — all data in Neon Postgres; stateless API (Vercel Function, no disk, no sessions) | `backend/src/db.js`, `backend/src/engine.js`, `api/index.js` | ✅ |
| REST API — `POST /api/vms`, `PATCH /api/vms/{id}`, `GET /api/hosts`, `GET /api/tenants/{id}/bill`, `GET /health` (+ more) | `backend/src/app.js` | ✅ |
| **Bonus:** consolidation button → packs VMs, powers empty hosts off and shows energy saved | Optimise page, `POST /api/maintenance/consolidate`, `GET /api/energy` | ✅ |
| **Bonus:** auto-scaling group — new VM from a template when average CPU passes a threshold | Optimise page, `GET/POST/PATCH/DELETE /api/autoscale/groups` | ✅ |
| **Bonus:** host utilisation heatmap over time | Optimise page, `GET /api/heatmap` | ✅ |
| **Bonus (AI, optional):** plain-English request → VM size + image (Hugging Face free model when `HF_TOKEN` is set, transparent rule-based parser otherwise) | Create VM page, `POST /api/ai/interpret` | ✅ |

**Interface.** A deliberately monochrome console (ink `#0b0b0b` on paper `#f2f1ec`, white cards, one alert accent `#ff3b00`), square corners everywhere, Archivo + JetBrains Mono, and smooth CSS transitions that respect `prefers-reduced-motion`. Admins get Overview, Hosts, VMs, Create VM, Tenants & bills, Optimise and Event log. Tenants get Overview, My VMs, New VM, My bill and Activity.

**Demo logins** (also shown as one-click buttons on the login screen):

| Role | Username | Password | Sees |
|---|---|---|---|
| Admin | `admin` | `admin123` | everything |
| Tenant | `cse-lab` | `lab123` | CSE Lab only |
| Tenant | `aiml-club` | `lab123` | AIML Club only |
| Tenant | `ds-research` | `lab123` | DS Research only |
| Tenant | `campus-drive` | `lab123` | CampusDrive Team only |

---

## 2. System parameters

Every page-1 value lives in **one file: [`backend/src/config.js`](backend/src/config.js)** (section `config.params`, `config.images`, `config.limits`). The same values are read by the engine, the API and the frontend (`GET /api/meta`), and echoed by `GET /health` and the boot log.

| Parameter | Value | Where it is set |
|---|---|---|
| Physical hosts | **4** (`host-1` … `host-4`) | `config.params.hostCount` (`HOST_COUNT`) |
| Each host | **16 physical cores, 32 GB RAM** | `config.params.hostCores`, `config.params.hostRamGB` |
| CPU overcommit | **1.5× → 24 vCPU per host** | `config.params.cpuOvercommit`, `vcpuPerHost = floor(cores × overcommit)` |
| RAM overcommit | **Never** — 32 GB per host is a hard limit | `backend/src/engine.js` `fits()` / `pickHost()` |
| Default placement | **Best-Fit**; the admin can switch to **First-Fit** live (persisted in the `settings` table, `PATCH /api/settings`) | `config.params.defaultPolicy` + `settings` table |
| Billing | **₹3 per vCPU-hour + ₹0.50 per GB-hour of RAM**, prorated per second | `config.params.billing` (`RATE_VCPU`, `RATE_RAM`) |
| OS image catalogue | 5 images — Ubuntu 24.04 LTS, Debian 12, Rocky Linux 9, Fedora 40, Windows Server 2022 (≥ 4 required) | `config.images` |
| VM size limits | 1–24 vCPU, 1–32 GB RAM, name ≤ 60 characters | `config.limits` |
| Energy (bonus) | 250 W per powered-on idle host, 0 W when off | `config.energy.hostIdleWatts` |
| Auto-scaling (bonus) | tick 15 s, cooldown 2 ticks, scale-down band 10 points below threshold | `config.autoscale` |
| Heatmap (bonus) | sample every 20 s, last 24 h, up to 4 000 samples | `config.heatmap` |

> **Viva tip — the live change.** Change `hostCores` (16 → 20), `cpuOvercommit` (1.5 → 2) or `RATE_VCPU` in `backend/src/config.js` (or the matching environment variable in **Vercel → Project → Settings → Environment Variables**), then commit & push (or **Deployments → ⋯ → Redeploy** after an env change). Every screen follows: `seed.js` re-syncs each host's virtual capacity from `config.js` on the first request after the new deployment, `GET /api/meta` and `GET /api/hosts` return the new numbers, and billing uses the new rate immediately. Use `POST /api/maintenance/consolidate` or flip the placement policy on the Hosts page for a one-click live demo without any deploy.

---

## 3. Technical architecture

![NimbusLab system architecture — browser SPA and serverless Express API on Vercel, Neon Postgres database](docs/architecture.png)

*(Source: [`docs/architecture.svg`](docs/architecture.svg) · PNG: [`docs/architecture.png`](docs/architecture.png))*

### Layers, where they run, and the service model of each

One Vercel project serves both the static frontend (`frontend/`) and the API (`api/index.js` → `/health` and `/api/*`). One Neon project holds the database. There is no second backend host and no root-directory split.

| Layer | What runs there | Cloud service (free plan) | Service model | Why this model |
|---|---|---|---|---|
| **Frontend** | Static single-page console — `index.html`, one CSS file, vanilla ES-module JavaScript (`frontend/`). No build step, no framework, no server code. | **Vercel Hobby** — static hosting on the global CDN (`vercel.json` → `outputDirectory: "frontend"`) | **PaaS** — we push files from GitHub; Vercel serves them over HTTPS from its edge network and handles caching and scaling. No OS or web server is managed by us. | Pure static assets are the cheapest, fastest and most elastic option: the CDN absorbs any number of concurrent students at zero cost; nothing can crash on a server. |
| **Backend** | **Node.js + Express 4** REST API (`backend/src/`): auth, placement engine, lifecycle, billing, bonus features. Runs as **one Vercel Function** (`api/index.js`, Node.js runtime, `vercel.json` rewrites send `/health` and `/api/*` to it) + `backend/src/server.js` is the same Express app for local development. | **Vercel Functions** (Hobby plan, Fluid compute) | **PaaS** (serverless / FaaS) — Vercel builds the function from the GitHub repo, terminates HTTPS, runs it per request on demand, scales instances up and down to zero automatically. We manage only application code. | Same origin as the frontend (no CORS, no `apiBase`, no separate service to configure), no server to patch or keep awake, and the process is disposable: it keeps no required state, so Vercel may cold-start or drop it freely. |
| **Database** | **Neon Postgres (Free)** — one project, database `neondb`, **9 tables**: `hosts`, `tenants`, `users`, `settings`, `vms`, `events`, `autoscale`, `utilization`, `runtime_ticks`. Accessed with the official `pg` driver through a pooled connection string (`DATABASE_URL`). | **Neon Postgres Free** (managed serverless Postgres) | **DBaaS** — a fully managed **PaaS** database. Neon handles the servers, storage, replication, backups and patching; we get a Postgres connection string and speak SQL. | Vercel Functions have no persistent disk, so persistence **must** be external. Neon keeps hosts, VMs, settings, users and the append-only event log across any number of cold starts and redeploys, scales compute to zero after 5 minutes idle so the free compute allowance lasts, and supports real SQL transactions (`SELECT … FOR UPDATE`) that keep placement consistent across concurrent function instances. |
| **Storage (objects / files)** | **Not used.** There are no user uploads; static assets come from GitHub → Vercel's CDN, and all records live in Postgres. | — | — | Adding object storage would add a service without adding a feature; the problem statement explicitly says object storage is not needed. |
| **Code** | Public GitHub repository (`api/`, `backend/`, `frontend/`, `docs/`). | **GitHub Free** | **SaaS** | Source control and the deploy trigger for Vercel (every push to the production branch creates a deployment, which also sets the commit hash `/health` reports). |
| **Optional AI bonus** | Plain-English → VM sizing (`POST /api/ai/interpret`). | **Hugging Face Inference API** (free, card-free) when `HF_TOKEN` is set; built-in deterministic parser otherwise. | **SaaS** (model inference API) | Innovation marks only; the feature always works without a token, so there is no hard dependency on a third party. |

**What "the product" is.** From a tenant's point of view NimbusLab is an **IaaS-style console** — on-demand self-service VMs, resource pooling across hosts, multi-tenancy, measured service and elasticity are all emulated in software. The cloud building blocks underneath it (Vercel static hosting, Vercel Functions, Neon Postgres) are consumed as **PaaS / DBaaS**, which is exactly why the deployment is small and free.

### How the pieces fit

- **Request flow:** Browser (SPA from Vercel's CDN) → `fetch('/api/...')` on the same origin over HTTPS with `Authorization: Bearer <token>` → Vercel's edge applies the `vercel.json` rewrites (`/health` → function, `/api/(.*)` → function, with `__route` carrying the original path) → the single Function `api/index.js` → Express route → auth middleware → engine → Postgres transaction on Neon → append-only `events` row → JSON response → the SPA re-renders. Every mutating request is committed to Neon before it returns; nothing important is cached in the function.
- **Vercel entry point (`api/index.js`):** every cold start lazily runs `ensureReady()` once (cached promise): connect the `pg` pool → create tables/indexes (`CREATE TABLE IF NOT EXISTS`, serialised across instances with `pg_advisory_xact_lock`) → idempotent seed (4 hosts, 4 tenants, 5 users, settings; upserts only, never wipes data) → start the tick clock in `runtime_ticks` and take a first heatmap sample. If the database is unreachable the function answers `503 {"error":"Service unavailable: database connection failed"}` instead of crashing. It also restores the original URL from `__route` when Vercel delivers the rewrite destination, adopts a body that Vercel's request helpers already parsed (so `express.json()` never reads a consumed stream), runs any due background ticks, and delegates to the Express app. `backend/src/server.js` is only for local development.
- **Stateless API:** login issues an **HMAC-SHA256 signed token** (`sub`, `username`, `role`, `tenantId`, `displayName`, 12 h expiry) using `JWT_SECRET`. Any function instance can verify it without a session store. The only in-memory items are the pool, the cached `ensureReady()` promise and a monotonic clock hint (`nextTs()` = `max(Date.now(), last + 1)`), so timestamps stay strictly increasing even across cold starts and instances. Nothing else survives a cold start — and nothing needs to.
- **Background jobs (serverless-safe):** locally `server.js` runs timers; on Vercel there is no long-lived process, so `runOpportunisticTicks()` runs the same jobs during ordinary API requests **only when they are due**. `claimTick(name, minIntervalMs)` is one atomic SQL statement — `INSERT INTO runtime_ticks … ON CONFLICT (name) DO UPDATE … WHERE runtime_ticks.last_at <= $3 RETURNING name` — so with many concurrent function instances exactly one wins the tick. *Heatmap sampler* every 20 s and *auto-scale tick* every 15 s write their results to Neon; after an idle period (no requests, Neon scaled to zero) the next request simply claims the overdue tick and resumes. The local `setInterval` timers and the serverless ticks share the same `bonus.js` functions.
- **Concurrency and the placement engine** (`backend/src/engine.js`):
  - *First-Fit* walks `host-1 → host-4` and takes the first host with enough free vCPU **and** RAM.
  - *Best-Fit* (default) places the VM where the normalised leftover capacity after placement is smallest, preferring hosts that are already powered on.
  - A host fits when `free.vCPU ≥ vCPU` and `free.RAM ≥ RAM`. If nothing fits, the API replies **409** with `error`/`reason` = `no host has <X> GB free RAM` (RAM is checked first because it is never overcommitted) or `no host has <X> vCPU free`, plus a `detail` line with the largest free capacity, and records a `vm.create.rejected` event.
  - Every capacity-changing operation (create, start, stop, terminate, migrate, consolidate, auto-scale) runs in a Postgres transaction (`db.tx`) that first locks the four host rows (`SELECT id FROM hosts ORDER BY id FOR UPDATE`) and then the VM row being changed. Concurrent requests on different function instances therefore serialise cleanly on the host rows: two students can never be granted the same free RAM. A rejected restart or rejected create commits its `…rejected` audit event inside the transaction and the 409 is returned afterwards, so the rejection is never lost.
  - A Stopped VM releases its vCPU and RAM but keeps its `hostId`. Restarting on a host that no longer has room auto-migrates the VM (First-Fit → try the other hosts in order; Best-Fit → tightest fit among other hosts) and logs both `vm.start` and `vm.migrate` — or rejects the restart with the exact reason and keeps the VM Stopped.
- **Live migration:** `PATCH /api/vms/:id {action:"migrate", targetHostId}` is admin-only, checks the target host has room for the VM's full vCPU + RAM (waking a powered-off target if needed), updates `hostId`, logs `vm.migrate` with `fromHostId`/`toHostId`, and never touches billing periods.
- **Metering and billing:** every lifecycle change appends to `events`. `GET /api/tenants/:id/bill` folds that tenant's events in `(ts, seq)` order: `vm.start` opens a Running period, `vm.stop` / `vm.terminate` closes it, and a still-open period is priced up to "now". Cost = `vCPU × hours × ₹3 + GB × hours × ₹0.50`, rounded per period and totalled. Time spent Stopped, or time since creation, is never billed; migrations never split a period.
- **Bonus features** (`backend/src/bonus.js`):
  - *Consolidation:* First-Fit-Decreasing packs Running VMs into the lowest-numbered hosts; Stopped VMs are parked on the least-loaded active host; empty hosts are marked `off` (`host.power_off` events). Energy saved = hosts off × 250 W, with kWh accumulated in `events` (`host.power_off` / `host.power_on`). Creating a VM can wake a powered-off host (`host.power_on`).
  - *Auto-scaling groups:* a template (tenant, image, vCPU, RAM, min/max count, threshold, band) plus a simulated average-CPU load. A 15 s tick random-walks the load for simulated groups and evaluates: load above threshold adds a VM from the template (or logs `autoscale.scale_up_rejected` with the placement reason); load below `threshold − band` terminates the newest auto-created VM. The Optimise page can pin a load (Surge 90% / Calm 10%) to trigger a scale decision immediately, bypassing the 2-tick cooldown.
  - *Heatmap:* the sampler stores each host's CPU/RAM utilisation every 20 s in `utilization` (capped at 4 000 samples); `GET /api/heatmap?bucketMinutes=15|30|60&hours=24` buckets them for a 4-row × N-column grid.
  - *AI sizing:* `POST /api/ai/interpret {prompt}` asks a free Hugging Face chat model when `HF_TOKEN` is configured and falls back to a transparent rule-based parser (students count → vCPU/RAM table, ML workloads get extra vCPU and 1.5× RAM, keywords pick the OS image). It only suggests — creation still goes through the normal validation and placement.
- **Security and tenancy:** passwords are hashed with `scrypt` + per-user salt; tokens are HMAC-signed and verified on every `/api/*` call; tenant accounts are forced to their own `tenantId` on create, list, bill, events and auto-scaling routes; admin-only routes are guarded by `requireAdmin`. CORS is restricted through `CORS_ORIGINS` (wildcard only if unset; the single-project deployment is same-origin so CORS is not even exercised). SQL uses parameterised queries only. No secret is in the repository — `.env.example` lists variable **names** only, and real values live in Vercel's environment variables.
- **HTTP errors:** validation failures return `400 {error}`; tenant isolation failures `403`; missing resources `404`; state conflicts and placement/restart/migration rejections `409` with a human-readable reason the UI shows verbatim.

### Repository layout

```
Cloudproject/
├─ api/
│  └─ index.js         ← Vercel Function entry point: the whole Express API for /health and /api/*
├─ vercel.json         ← Vercel config: static frontend/ (CDN) + rewrites (/health, /api/*) + headers
├─ package.json        ← dependencies Vercel installs at the repo root (express, cors, dotenv, pg) + scripts
├─ backend/
│  ├─ src/
│  │  ├─ config.js     ← ALL system parameters (page 1 values) live here
│  │  ├─ db.js         ← Postgres layer: pg Pool on Neon in production; embedded PGlite for local dev/tests only
│  │  ├─ bootstrap.js  ← shared boot: ensureReady() (schema + seed + tick clock) and opportunistic serverless ticks
│  │  ├─ seed.js       ← idempotent first-boot seed: 4 hosts, 4 tenants, 5 users, settings
│  │  ├─ mappers.js    ← row → API JSON mappers (_id, camelCase, ISO timestamps)
│  │  ├─ auth.js       ← scrypt password hashes, HMAC-SHA256 tokens, route guards
│  │  ├─ engine.js     ← transactional placement, lifecycle, live migration, event log, billing
│  │  ├─ bonus.js      ← consolidation, energy, auto-scaling groups, heatmap
│  │  ├─ ai.js         ← optional Hugging Face call + transparent heuristic fallback
│  │  ├─ app.js        ← Express app: CORS, JSON, routes, local static frontend, error handler
│  │  └─ server.js     ← local development server only: ensureReady → timers → HTTP listen
│  ├─ test/api.test.js ← end-to-end API test suite (146 checks, PGlite in-memory)
│  ├─ .env.example     ← environment variable names only
│  └─ package.json
├─ frontend/           ← served as-is by Vercel's CDN (no build step)
│  ├─ index.html
│  ├─ config.js        ← window.NIMBUS_CONFIG.apiBase (empty = same origin)
│  ├─ css/styles.css
│  └─ js/              ← api.js, util.js, components.js, views-*.js, app.js (hash router, polling)
├─ docs/
│  ├─ architecture.svg / architecture.png
│  └─ DEMO.md          ← 2–3 minute demo video script & viva checklist
├─ .gitignore
└─ README.md
```

---

## 4. Proof of zero cost

Only free plans are used. No credit or debit card was entered on any platform, no paid plan or pay-as-you-go plan was started, no trial credits were consumed, and no resource is billed on overage.

| Service | Plan | What the free plan gives us | What happens at the limit | Cost |
|---|---|---|---|---|
| **Vercel** (frontend CDN) | Hobby | Static hosting for `frontend/`, global CDN, HTTPS, ~100 GB fast data transfer / month | The project/team **pauses**; it is never billed | **₹0** |
| **Vercel** (backend API) | Hobby (Functions / Fluid compute) | Per the problem statement: 100 GB-hours of function execution + 100,000 function invocations / month, functions scale to zero when idle. Vercel's 2026 Hobby guidelines list 4 active-CPU hours, 360 GB-hours of provisioned memory and 1,000,000 invocations / month | The Hobby team is **paused** until the next billing cycle; no card on file, so nothing is charged | **₹0** |
| **Neon Postgres** (database) | Free | 1 GB Postgres storage per project, 100 CU-hours (compute-hours) per project / month, 5 GB egress / project, 100 projects, **no expiry**; compute **scales to zero after 5 minutes idle** (the next query is slower — the compute wakes) | Usage stops at the free limits: when the 100 CU-hours are used the compute is suspended until the next monthly cycle; when 1 GB is full, writes fail but data is kept; nothing is deleted and nothing is billed | **₹0** |
| **Hugging Face Inference API** (optional AI) | Free | Chat completions for `POST /api/ai/interpret` when `HF_TOKEN` is set | The endpoint silently falls back to the built-in parser | **₹0** |
| **GitHub** (code + deploy trigger) | Free | Public repository, commits from the student's own account | — | **₹0** |
| **Google Fonts** (Archivo, JetBrains Mono) | Free | Web fonts served from Google's CDN | System fonts are used if unreachable | **₹0** |
| Object storage | — | Not needed and not used | — | **₹0** |

**No card was entered, no paid plan was started.** The local development fallback — embedded **PGlite** (real Postgres compiled to WebAssembly, in memory, an open-source dev dependency) — starts only when `DATABASE_URL` is empty and `NODE_ENV` is not `production`. On Vercel, `NODE_ENV=production` and `DATABASE_URL` points at Neon, so PGlite is never used in production; without `DATABASE_URL` the production code refuses to use it (`DATABASE_URL is required in production`, surfaced as a `503` from `/health`).

> **Note for the 7-day evaluation window:** nothing needs to be kept warm. Vercel Functions scale to zero and wake on the next request; Neon scales to zero after 5 minutes idle and wakes on the first query. The first request after a quiet period therefore takes a little longer (cold start + Neon wake, typically 1–2 s), then the console is normal speed. Opening the app once a day and clicking a demo login is enough to confirm everything is alive.

---

## 5. Scaling to 800 users

**The load.** 800 students using the console at the same time means roughly: a login burst at the start of a lab slot, 800 open dashboards refreshing every 10 s (the frontend re-fetches the current view every 10 s and pauses when the tab is hidden, a modal is open or an input is focused), i.e. **~80 read requests/second** at steady state, plus write bursts (VM create / start / stop / terminate / auto-scale ticks). Each API call is one Vercel Function invocation and one or more Neon queries. Each admin dashboard refresh reads `hosts` + all active `vms` + recent `events`.

**What happens today, and what fails first**

1. **Vercel Hobby function allowance (first to fail).** 80 req/s is ~288,000 function calls per hour. The problem statement's Hobby allowance of 100,000 calls/month is consumed in **~21 minutes** of continuous 800-user polling (Vercel's current Hobby guidelines of 1M invocations/month would last ~3.5 hours, and 4 active-CPU hours / 360 GB-hours of provisioned memory also bind quickly). When the included usage is exceeded, Vercel pauses the Hobby team — it does not bill — so a full lab slot of 800 users cannot run on Hobby alone. The static frontend on the CDN, by contrast, does not notice 800 users at all.
2. **Neon Free compute and connections (second).** 100 CU-hours/project/month with the default 0.25 CU compute = 400 active compute-hours, but only while the compute is awake. Continuous 800-user load never lets it scale to zero after 5 minutes, so the monthly allowance is gone in ~16.7 days of round-the-clock traffic at 0.25 CU (about 50 hours if autoscaling reaches the Free maximum of 2 CU). The 5 GB monthly egress and the 1 GB storage cap also come under pressure (`events` grows by one row per action; a bill folds a tenant's whole event log on every read, so it is O(events of that tenant)). Pooled connections (`-pooler` host in `DATABASE_URL`) plus a small pool per function instance (`PG_POOL_MAX`, default 3) keep connection counts bounded even when Vercel runs many instances.
3. **Write serialisation inside Postgres (third).** Every capacity-changing operation takes `FOR UPDATE` on the four host rows, so writes serialise across function instances. That is deliberate — it guarantees no host is ever over-allocated by two concurrent requests — and is easily fast enough for lab-slot write rates (tens of writes per second), but it is a single global lock rather than per-host locking. Reads are not blocked by it (MVCC). Each API request also runs two tiny `runtime_ticks` upserts so background jobs are claimed exactly once; at 80 req/s that is 160 extra small queries per second.
4. **Cold starts after idle.** After 5 idle minutes the Neon compute is suspended and Vercel's function instances are gone, so the first students of a lab slot wait a little longer for the first page/API response (wake Neon + function cold start + `ensureReady` on the fresh instance). This is a latency cost, not an error; everything recovers automatically.

**How elasticity handles it**

The app is written **stateless** for exactly this reason: signed tokens instead of sessions, every read/write goes to Neon, schema creation and seeding are idempotent, and placement is transactional. Any number of function instances can run at once without code changes — horizontal scaling is a capacity decision, not a rewrite:

- **Elastic frontend (already):** static files on Vercel's CDN scale automatically and cost nothing — 800 or 8 000 users are served from edge caches.
- **Elastic API (already serverless):** Vercel Functions create instances on demand. To survive 800 users within free/low cost, first cut the request volume: pause polling when hidden (already done), lengthen the interval (10 s → 30 s is 3× fewer calls), serve `ETag`/`304` responses or a few seconds of cached host snapshot, and return only the fields the current screen needs. Cutting ~80 req/s of polling to ~10 req/s of cached reads is the single biggest win. For sustained 800-user slots the Hobby allowance is the hard ceiling: that needs Vercel Pro (pay-as-you-go beyond the included credit) or a scheduled lab-slot budget.
- **Background jobs off the hot path:** on Vercel every request runs the two tick-claim queries. At scale, move the heatmap sampler and auto-scale tick to a scheduled job (e.g. a Cron trigger on a paid plan, or an external scheduler calling an admin-only tick endpoint) so normal reads do not pay for them; the SQL-claimed `runtime_ticks` design already makes that switch safe.
- **Elastic database:** Neon scales compute (up to 2 CU on Free, more on paid plans), supports 3 read replicas per project, and its paid plans remove the scale-to-zero and CU-hour ceilings. For heavy read traffic, send dashboards/heatmaps to a read replica and keep writes on the primary. Bills move from fold-on-read to incrementally materialised per-VM totals, `events` is archived in time buckets, and the heatmap retention stays capped. Indexes already exist on `vms(tenant_id)`, `vms(host_id)`, `vms(group_id)`, `vms(state)`, `events(ts)`, `events(tenant_id, ts)`, `events(type)` and `utilization(ts)`.
- **Atomic placement (already):** the Postgres transactions with `SELECT … FOR UPDATE` on hosts and VM rows replace what would otherwise be a latent race the moment there is more than one API instance. If write throughput ever demanded it, the next step is per-host row locking or an optimistic reservation with retry; the client contract does not change.
- **Honest summary for the viva:** at 800 simultaneous users the free tiers do not fail because the design is wrong — they fail at *allowances and shared capacity*: Vercel Hobby's function calls/CPU first (a lab slot of continuous polling exhausts them in minutes to hours), then Neon's 100 CU-hours/1 GB if the load never sleeps. The stateless functions, CDN frontend, transactional Postgres and external database mean the fixes are elastic scale-out (paid serverless allowance, a bigger Neon compute/read replica), less polling/caching, and moving ticks to a scheduler — no code depends on being a single process.

---

## 6. Setup and API

### Run it locally

Requirements: **Node.js ≥ 20** (built and tested on Node 24) and npm. Git is only needed to clone/push.

```powershell
cd backend
npm install
Copy-Item .env.example .env   # optional for local dev — see note below
npm start
```

Open **http://localhost:4000** — Express serves the API *and* the `frontend/` folder on the same origin, so no CORS or API-URL configuration is needed for local work.

- **Database locally:** if `DATABASE_URL` is empty (and `NODE_ENV` is not `production`), `db.js` starts an embedded **PGlite** Postgres (in memory, real Postgres compiled to WebAssembly, `@electric-sql/pglite` dev dependency) and creates + seeds the tables on boot. Nothing to install or download beyond `npm install`. To use your real Neon database locally, put its pooled connection string in `backend/.env` as `DATABASE_URL`; data then persists exactly as in production.
- **Production mode never uses PGlite:** with `NODE_ENV=production` and no `DATABASE_URL` (or `POSTGRES_URL` / `NEON_DATABASE_URL`), `db.js` refuses to start ("DATABASE_URL is required in production").
- **Run the test suite** (spawns its own local server on port 4399 with PGlite in memory; 146 checks):

```powershell
cd backend
$env:TEST_PORT = '4399'
npm test                      # → ==== 146 passed, 0 failed ====
```

- **Optional — emulate Vercel locally:** `npm install` once at the repo root (that is what Vercel installs), then `npx vercel dev` from the repo root. It serves `frontend/` and routes `/health` + `/api/*` through `api/index.js` on http://localhost:3000, using PGlite when `DATABASE_URL` is unset in development. (If the Vercel CLI cannot create its builder cache on Windows, use `cd backend; npm start` instead — same Express app.)

### Environment variables (`backend/.env.example`)

`.env.example` lists **names only**; copy it to `backend/.env` for local use, or enter the values in **Vercel → Project → Settings → Environment Variables**. The real `.env` is git-ignored and must never be pushed.

| Variable | Required? | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | **Yes in production** | — (PGlite locally when empty) | **Neon pooled connection string**, e.g. `postgresql://user:password@ep-xxxx-pooler.region.aws.neon.tech/neondb?sslmode=require`. Aliases also accepted: `POSTGRES_URL`, `NEON_DATABASE_URL` (the Vercel ↔ Neon integration sets `DATABASE_URL`). |
| `JWT_SECRET` | **Yes in production** | dev placeholder | Long random string used to HMAC-sign login tokens; set it in Vercel so tokens survive redeploys and cannot be forged |
| `ROLL_NO` | **Yes** | `YOUR_ROLL_NO` | University roll number returned by `GET /health` |
| `COMMIT_SHA` | No | Vercel sets `VERCEL_GIT_COMMIT_SHA` automatically for Git deployments; otherwise `dev` | Commit hash returned by `GET /health`. Leave unset on Vercel; set it only to override (e.g. CLI deploys without Git metadata) |
| `PORT` | No | `4000` | HTTP port (local Node server only; ignored by Vercel Functions) |
| `CORS_ORIGINS` | Optional | `*` | Comma-separated origins allowed to call the API; not needed for the single same-origin Vercel project, useful if you point another site at the API |
| `ADMIN_PASSWORD` | No | `admin123` | Overrides the demo admin password used when seeding the first admin user |
| `HF_TOKEN` | No (AI bonus only) | empty | Free Hugging Face token; when set, `/api/ai/interpret` calls the model |
| `HF_MODEL` | No | `meta-llama/Llama-3.1-8B-Instruct` | Hugging Face chat model used when `HF_TOKEN` is set |
| `HOST_COUNT`, `HOST_CORES`, `HOST_RAM_GB`, `CPU_OVERCOMMIT` | No | `4`, `16`, `32`, `1.5` | Override the system parameters in `config.js` |
| `RATE_VCPU`, `RATE_RAM` | No | `3`, `0.5` | Override the billing rates (₹ per vCPU-hour, ₹ per GB-hour) |
| `PG_POOL_MAX` | No | `3` | Max Postgres connections per function instance (put through Neon's pooler) |
| `USE_LOCAL_DB` | Local only — **never in production** | unset (`true` locally when no URL and `NODE_ENV` ≠ `production`) | Force the embedded PGlite fallback (legacy alias `USE_MEMORY_DB` still accepted) |

### Deploy for free: Neon Postgres + Vercel (≈ 15 minutes)

**Architecture of the deployment:** **one** Vercel project at the repo root serves both `frontend/` (static, CDN) and `api/index.js` (serverless Express API for `/health` and `/api/*`), and connects to **one** Neon Postgres project. No Render, no second Vercel project, no root-directory split.

**Step 1 — Push the code to a public GitHub repository**

Use a repository under your **personal GitHub account** (Vercel Hobby cannot connect to repositories owned by GitHub organizations).

```powershell
git remote add origin https://github.com/<your-username>/nimbuslab.git
git push -u origin main
```

**Step 2 — Create the Neon Postgres database (free, no card)**

1. Sign up at **https://neon.com** (GitHub/Google login works; no payment method required) → **Create project** → name it `nimbuslab`. Pick the region closest to where your Vercel Function will run: Vercel Functions default to `iad1` (US East), which pairs well with Neon's **AWS us-east-1**; for India, pick Neon's **AWS ap-southeast-1 (Singapore)** and optionally change the Vercel Function region in Project → Settings → Functions later. Leave the default Postgres version, branch `main` and database `neondb`.
2. Copy the **pooled** connection string: on the project's Connect/Quickstart screen toggle **Connection pooling** (or use the "Pooled connection" string) — its host contains **`-pooler`**:
   `postgresql://<user>:<password>@ep-xxxx-pooler.<region>.aws.neon.tech/neondb?sslmode=require`
   That single string is the `DATABASE_URL`. (The non-pooled string also works, but the pooled one is recommended for serverless functions.)
3. You do **not** need to create tables. The first request after deployment creates all 9 tables (`CREATE TABLE IF NOT EXISTS`), applies indexes and seeds the 4 hosts, 4 tenants, 5 users and default settings — idempotently.

**Step 3 — Create the Vercel project (Hobby, no card)**

1. Sign up at **https://vercel.com** with GitHub (Hobby plan, no payment method required) → **Add New… → Project → Import Git Repository** → select your `nimbuslab` repo.
2. Leave the defaults that [`vercel.json`](vercel.json) expects:
   - **Root Directory:** `./` (repo root — do **not** set it to `frontend` or `backend`),
   - **Framework Preset:** `Other` (`framework: null` in `vercel.json`),
   - **Build Command:** empty (there is nothing to build),
   - **Output Directory:** `frontend` (set by `vercel.json`; static files are served from the CDN),
   - **Install Command:** default (`npm install` at the root — root `package.json` lists `express`, `cors`, `dotenv`, `pg` for the function, and `api/index.js` imports `backend/src/app.js` from the same repo). Root `package.json` pins `"engines": { "node": "24.x" }`, so Vercel builds and runs the function on Node.js 24 (the same major version the app is tested on).
3. Under **Environment Variables** (applies to Production and Preview) add at least:

   | Key | Value |
   |---|---|
   | `DATABASE_URL` | your Neon **pooled** connection string from Step 2 |
   | `ROLL_NO` | your university roll number, e.g. `25CS1001` (returned by `/health`) |
   | `JWT_SECRET` | a long random string (e.g. 32+ random hex characters) |
   | `ADMIN_PASSWORD` | optional — overrides `admin123` |
   | `HF_TOKEN` / `HF_MODEL` | optional — AI bonus only |

   Leave `COMMIT_SHA` unset (Vercel injects `VERCEL_GIT_COMMIT_SHA`). Then click **Deploy**.

**Step 4 — Connect Vercel ↔ Neon (choose one)**

- **Option A — Vercel Marketplace Neon integration (recommended; Vercel creates/configures Neon for you).** In the Vercel project open **Storage** (or **Integrations → Marketplace**) → **Neon** → **Connect** / **Create new** → authorize Neon → create a new Neon database or link your existing `nimbuslab` project/branch `main` → choose the environments (**Production** and **Preview**) → **Connect**. Vercel injects the connection variables into the project (pooled `DATABASE_URL`, plus `PG*` / `POSTGRES_URL` etc. — the app reads `DATABASE_URL`, `POSTGRES_URL` or `NEON_DATABASE_URL`). **Redeploy** afterwards: **Deployments → ⋯ → Redeploy**. Env-var changes only take effect in a new deployment. If you created the Neon database through this integration, skip the manual `DATABASE_URL` variable in Step 3.
- **Option B — manual connection (Neon dashboard + Vercel env var).** Neon Console → your project → **Connect** → copy the **pooled** connection string → Vercel → Project → **Settings → Environment Variables** → add `DATABASE_URL` (Production and Preview) → **Save** → **Deployments → ⋯ → Redeploy** (or push any commit).

Both options end in the same state: the Vercel Function has `DATABASE_URL` in its runtime environment and talks to Neon over TLS (`sslmode=require`).

**Step 5 — Verify the live deployment**

1. Open **`https://<your-app>.vercel.app/health`** → it must return
   `{"roll_no":"<your roll number>","problem":1,"commit":"<40-char commit sha>"}`.
   Compare `commit` with `git rev-parse HEAD` (and with the latest commit on GitHub). Vercel sets `VERCEL_GIT_COMMIT_SHA` for Git-triggered deployments.
2. Open **`https://<your-app>.vercel.app/`** → the login page loads from the CDN and calls the API on the same domain (`frontend/config.js` has `apiBase: ''`). The very first request after deployment creates and seeds the schema in Neon, so it may take a second or two.
3. Sign in as `admin` / `admin123`, confirm the host dashboard shows 4 hosts × 16 cores / 32 GB / 24 vCPU, create a VM, and open **Tenants & bills**.
4. Sign in as `cse-lab` / `lab123` and confirm only its own VMs, events and bill are visible.

**Optional — Vercel CLI instead of the dashboard**

```powershell
npm i -g vercel
vercel login
vercel link                       # link this folder to the Vercel project
vercel env add DATABASE_URL production   # paste the Neon pooled string
vercel env add ROLL_NO production
vercel env add JWT_SECRET production
vercel --prod
```

Git-based deployments are recommended so `VERCEL_GIT_COMMIT_SHA` (and therefore `/health`'s `commit`) matches the repo automatically; with pure CLI deploys set `COMMIT_SHA` yourself.

**Troubleshooting the deployment**

| Symptom | Cause / fix |
|---|---|
| `/health` returns `503 {"error":"Service unavailable: database connection failed"}` | `DATABASE_URL` is missing/wrong or Neon is unreachable. Check Vercel → Deployments → Functions/Runtime logs, fix the variable, then **Redeploy** (env changes do not apply to existing deployments). |
| `/health` shows `"commit":"dev"` | The deployment has no Git metadata (e.g. `vercel deploy` from a folder without Git) or system env vars are disabled. Deploy from GitHub; or enable **Project → Settings → Environment Variables → Enable access to System Environment Variables** and redeploy; or set `COMMIT_SHA` to `git rev-parse HEAD`. |
| `/health` shows an older commit than GitHub | You are looking at an older/preview URL or the latest push has not finished deploying. Open the latest Production deployment from the Vercel dashboard. |
| Page loads but API calls fail (404 HTML/JSON) | Make sure the project root is the repo root (so `/api/index.js` is deployed) and `vercel.json` exists — do not create a second project with Root Directory `frontend`. Check `https://<your-app>.vercel.app/api/meta` directly. |
| First request after a quiet period is slow (1–2 s) | Expected: Vercel Function cold start + Neon compute waking from scale-to-zero after 5 minutes idle. Subsequent requests are fast. |
| 500 on a fresh database on the very first request | Open Vercel → Deployments → latest → Logs (Runtime) and check the `[nimbuslab]` error line. A common cause is a malformed `DATABASE_URL` (copy the whole pooled string including `?sslmode=require`). |

### API endpoints

Base URL: `https://<your-app>.vercel.app` (or `http://localhost:4000` locally). All `/api/*` routes except `/api/meta` and `/api/auth/login` need `Authorization: Bearer <token>`. Errors are JSON: `{ "error": "…" }` (plus `rejected`, `policy`, `reason`, `detail` on placement rejections).

| Method & path | Access | Body / query | What it does |
|---|---|---|---|
| `GET /health` | Public | — | `{ "roll_no", "problem": 1, "commit" }` |
| `GET /api/meta` | Public | — | Parameters, image catalogue, limits, tenants, demo accounts, placement policy, AI flag |
| `POST /api/auth/login` | Public | `{ username, password }` | Returns `{ token, user }` (HMAC-signed Bearer token, 12 h) |
| `GET /api/auth/me` | Any user | — | Current user from the token |
| `GET /api/vms` | Any user | `?state=&tenantId=` (tenantId admin-only) | VMs — tenants see only their own |
| `POST /api/vms` | Any user | `{ name, tenantId?, vcpu, ramGB, image }` | **Create VM.** `201 { vm, hostId, policy }`, or `409 { error, rejected, policy, reason, detail }` with e.g. `no host has 12 GB free RAM`. Tenants may only create for themselves. |
| `GET /api/vms/:id` | Owner or admin | — | One VM |
| `PATCH /api/vms/:id` | Owner or admin (`migrate`: admin only) | `{ action: "start" \| "stop" \| "terminate" \| "migrate", targetHostId? }` | **Lifecycle / migration.** `start` may auto-migrate (`migrated`, `from`, `to`) or return `409` with the reason; `migrate` requires room on the target (`from`, `to`, `migrated`); `stop` frees CPU/RAM but keeps the host; `terminate` releases resources and closes the Running period |
| `GET /api/hosts` | Admin | — | **Host dashboard data:** each host's physical + virtual capacity, used, free, usage %, VMs, state; plus active `placementPolicy`, `energy` summary and `params` |
| `GET /api/settings` | Admin | — | Current placement policy + params/limits/images |
| `PATCH /api/settings` | Admin | `{ placementPolicy: "best-fit" \| "first-fit" }` | Switch placement policy (persisted in `settings`, event logged) |
| `GET /api/tenants` | Admin | — | All tenants with active VM count, vCPU-h, GB-h and bill total |
| `GET /api/tenants/:id/bill` | Admin or that tenant | — | **Bill from the event log:** totals, vCPU-h, GB-h, CPU/RAM split, and per VM every Running period (`start`, `end`, `seconds`, `hours`, `vcpuHours`, `gbHours`, `cost`, `ongoing`) |
| `GET /api/events` | Any user (scoped) | `?limit=&type=&tenantId=` | Event log, newest first (tenants see only their own events) |
| `POST /api/maintenance/consolidate` | Admin | — | **Bonus:** pack VMs (FFD), power empty hosts off; returns `moved`, `moves`, `poweredOff`, `hostsBefore/After`, `energy` |
| `GET /api/energy` | Admin | — | **Bonus:** hosts on/off, kW saved now, kWh saved, current draw |
| `GET /api/autoscale/groups` | Any user (tenants: own) | — | **Bonus:** auto-scaling groups with load, count, members, last action |
| `POST /api/autoscale/groups` | Any user | `{ name, tenantId?, image, vcpu, ramGB, minCount, maxCount, threshold?, band?, load?, simulate? }` | Create a group; spawns `minCount` VMs from the template |
| `GET /api/autoscale/groups/:id` | Owner or admin | — | One group |
| `PATCH /api/autoscale/groups/:id` | Owner or admin | `{ load }` (pins load and evaluates immediately, forcing a scale decision) or `{ simulate, enabled, threshold, band, minCount, maxCount }` | Drive or pause the group; returns `{ group, evaluation }` when load is set |
| `DELETE /api/autoscale/groups/:id` | Owner or admin | — | Delete group and terminate its member VMs |
| `GET /api/heatmap` | Admin | `?bucketMinutes=15\|30\|60&hours=24` | **Bonus:** per-host CPU/RAM buckets for the heatmap grid |
| `POST /api/ai/interpret` | Any user | `{ prompt }` | **Bonus:** `{ name, vcpu, ramGB, image, imageName, rationale, source }` from plain English |
| anything else under `/api/*` | — | — | `404 { error: "API route not found" }` |

**Quick checks with `curl`**

```bash
curl https://<your-app>.vercel.app/health

TOKEN=$(curl -s -X POST https://<your-app>.vercel.app/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"admin123"}' | jq -r .token)

curl -H "Authorization: Bearer $TOKEN" https://<your-app>.vercel.app/api/hosts

curl -X POST https://<your-app>.vercel.app/api/vms \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"python-lab-01","tenantId":"cse-lab","vcpu":4,"ramGB":8,"image":"ubuntu-24.04"}'

curl -X PATCH https://<your-app>.vercel.app/api/vms/<vmId> \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"stop"}'

curl -X PATCH https://<your-app>.vercel.app/api/vms/<vmId> \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"migrate","targetHostId":"host-2"}'

curl -H "Authorization: Bearer $TOKEN" https://<your-app>.vercel.app/api/tenants/cse-lab/bill
```

`PATCH /api/vms/{id}` accepts `start`, `stop`, `terminate` and `migrate`; `GET /api/hosts` and `GET /api/tenants/{id}/bill` are the other routes the problem statement names explicitly, and all four are implemented exactly at those paths.

---

## 7. Important links

Replace the bracketed placeholders after deploying — evaluators open these directly.

| | Link |
|---|---|
| **Live demo (frontend, Vercel)** | **[https://YOUR-APP.vercel.app](https://YOUR-APP.vercel.app)** |
| **Backend `/health`** | **[https://YOUR-APP.vercel.app/health](https://YOUR-APP.vercel.app/health)** |
| **GitHub repository (public)** | **[https://github.com/YOUR-USERNAME/nimbuslab](https://github.com/YOUR-USERNAME/nimbuslab)** |
| **Demo video (2–3 min, unlisted YouTube / Drive)** | **[https://youtu.be/XXXXXXXXXXX](https://youtu.be/XXXXXXXXXXX)** |
| Architecture diagram | [`docs/architecture.png`](docs/architecture.png) · [`docs/architecture.svg`](docs/architecture.svg) |
| Test login for evaluators | `admin` / `admin123` (admin) · `cse-lab` / `lab123` (tenant) — demo buttons are on the login screen |
| Demo script & viva checklist | [`docs/DEMO.md`](docs/DEMO.md) |

**Submission form — what goes in each field**

| Form field | What to enter |
|---|---|
| Roll number, full name, section | your details |
| Problem chosen | Problem 1 — NimbusLab |
| Deployed frontend URL | `https://YOUR-APP.vercel.app` |
| Backend `/health` URL | `https://YOUR-APP.vercel.app/health` (same Vercel project) |
| Public GitHub repo URL | `https://github.com/YOUR-USERNAME/nimbuslab` (make sure the repo is public and pushed) |
| Demo video link | unlisted YouTube or Google Drive link to the 2–3 minute recording ([`docs/DEMO.md`](docs/DEMO.md) script) |
| Architecture diagram | upload `docs/architecture.png` (or export `docs/architecture.svg` as PDF) |
| Cloud services used, layer by layer | Frontend: Vercel Hobby (static hosting + CDN) · Backend: Vercel Functions (Hobby, Node.js/Express serverless) · Database: Neon Postgres Free (DBaaS) · Code: GitHub Free · Optional AI: Hugging Face Inference API |
| Test login | `admin` / `admin123` (admin) and `cse-lab` / `lab123` (tenant) |
| AI tools used | list what you actually used — see §8 |
| Declaration checkbox | tick after reading the declaration in §8 |

**Before you submit:** confirm `/health` shows `problem: 1`, your `ROLL_NO`, and a `commit` equal to the latest commit on GitHub (`git rev-parse HEAD`); confirm the latest `main` commit is deployed in Vercel (Production); keep `DATABASE_URL`, `JWT_SECRET` and other secrets only in Vercel env vars.

**After you submit:** do **not** push or redeploy after the deadline (any new deployment changes `/health`'s commit and breaks the "commit matches repo" check). Keep the Vercel project and the Neon project alive for the 7-day evaluation window — both are free and pause/scale to zero on their own without deleting data.

---

## 8. Declaration

I declare that this work is my own individual work, done during the 48 hours of Cloud Hackathon 2026, and I can explain every part of it. No code was copied from another student, and all secrets live in platform environment variables, never in this repository.

**AI tools used, and what for:** _[edit this list to match exactly what you used]_ an AI coding assistant (OpenCode coding agent, DeepSeek V4.1 Flash model) was used to help generate the Express API, the frontend views, the end-to-end tests, the architecture diagram and draft this README, and to review code; all design decisions and the final submitted code were reviewed and are understood by me. [Add any other tools, or write "None" if not applicable.]

**Signature:** [Your Full Name] · [Your Roll Number] · [Date]

---

### Appendix — demo walkthrough (what evaluators will see)

See [`docs/DEMO.md`](docs/DEMO.md) for a timed 2–3 minute recording script and a viva checklist (what to change live, what to expect, and where each feature lives in the code).
