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

NimbusLab behaves like a small IaaS provider for the ABES computer centre: students and clubs (tenants) ask for virtual machines, the system places them on a pool of four simulated physical hosts, tracks each VM through **Running → Stopped → Terminated**, lets the admin live-migrate VMs, and bills every tenant from an append-only event log. Hosts, VMs and bills are simulated as data — no real hypervisor runs and no real money is charged — but the console itself is genuinely deployed on the cloud and all state lives in MongoDB Atlas, so a restart or redeploy loses nothing.

**What is implemented**

| Requirement | Where it lives | Status |
|---|---|---|
| Host dashboard — physical capacity, virtual capacity after 1.5× CPU overcommit, live used/free | Overview + Hosts pages, `GET /api/hosts` | ✅ |
| Create VM — name, tenant, vCPU, RAM, OS image (5 images), placed by active policy, rejected with the exact reason (`no host has 12 GB free RAM`) | Create VM page, `POST /api/vms` | ✅ |
| VM lifecycle — Running / Stopped / Terminated; Stopped frees CPU + RAM but keeps its host slot; restart on a full host auto-migrates or is rejected with the reason | VMs page, `PATCH /api/vms/:id` | ✅ |
| Live migration — admin only, target must have room, every move is logged | Hosts / VMs → *Move* modal, `PATCH /api/vms/:id {action:"migrate"}` | ✅ |
| Tenant isolation — a tenant sees only its own VMs, events and bill; admin sees everything | Server-side `tenantId` scoping + UI | ✅ |
| Metering & billing — rebuilt from `vm.start` / `vm.stop` events (Running periods only, never time since creation) | Bill page, Tenants page, `GET /api/tenants/:id/bill` | ✅ |
| Persistent state — all data in MongoDB Atlas, stateless API | `backend/src/db.js`, `backend/src/engine.js` | ✅ |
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
| Default placement | **Best-Fit**; the admin can switch to **First-Fit** live (persisted in MongoDB, `PATCH /api/settings`) | `config.params.defaultPolicy` + `settings` collection |
| Billing | **₹3 per vCPU-hour + ₹0.50 per GB-hour of RAM**, prorated per second | `config.params.billing` (`RATE_VCPU`, `RATE_RAM`) |
| OS image catalogue | 5 images — Ubuntu 24.04 LTS, Debian 12, Rocky Linux 9, Fedora 40, Windows Server 2022 (≥ 4 required) | `config.images` |
| VM size limits | 1–24 vCPU, 1–32 GB RAM, name ≤ 60 characters | `config.limits` |
| Energy (bonus) | 250 W per powered-on idle host, 0 W when off | `config.energy.hostIdleWatts` |
| Auto-scaling (bonus) | tick 15 s, cooldown 2 ticks, scale-down band 10 points below threshold | `config.autoscale` |
| Heatmap (bonus) | sample every 20 s, last 24 h, up to 4 000 samples | `config.heatmap` |

> **Viva tip — the live change.** Change `hostCores` (16 → 20), `cpuOvercommit` (1.5 → 2) or `RATE_VCPU` in `backend/src/config.js` (or the matching environment variable on Render), redeploy, and every screen follows: `seed.js` re-syncs each host's virtual capacity from `config.js` on boot, `GET /api/meta` and `GET /api/hosts` return the new numbers, and billing uses the new rate immediately. Use `POST /api/maintenance/consolidate` or switch placement policy on the Hosts page for a one-click live demo.

---

## 3. Technical architecture

![NimbusLab system architecture — browser SPA on Vercel, stateless Express API on Render, MongoDB Atlas](docs/architecture.png)

*(Source: [`docs/architecture.svg`](docs/architecture.svg) · PNG: [`docs/architecture.png`](docs/architecture.png))*

### Layers, where they run, and the service model of each

| Layer | What runs there | Cloud service (free plan) | Service model | Why this model |
|---|---|---|---|---|
| **Frontend** | Static single-page console — `index.html`, one CSS file, vanilla ES-module JavaScript (`frontend/`). No build step, no framework, no server code. | **Vercel Hobby** (static hosting on a global CDN) | **PaaS** — we push files from GitHub; Vercel builds/serves them over HTTPS from its edge network, handles caching and scaling. No OS or web server is managed by us. | Pure static assets are the cheapest, fastest and most elastic option: the CDN absorbs any number of concurrent students at zero cost; nothing can crash on a server. |
| **Backend** | **Node.js 20 + Express 4** REST API (`backend/src/`): auth, placement engine, lifecycle, billing, bonus features. One stateless process. | **Render — Free Web Service** | **PaaS** — we push code, Render builds (`npm ci --omit=dev`) and runs `npm start`, terminates HTTPS, health-checks `/health` and restarts the process when needed. We manage only application code. | Git-push deploys, managed TLS and a public HTTPS URL with no card. The process is disposable: it keeps no required state, so Render may sleep or restart it freely. |
| **Database** | **MongoDB Atlas M0** — one database `nimbuslab` with 8 collections: `hosts`, `vms`, `events`, `users`, `tenants`, `settings`, `autoscale`, `utilization`. | **MongoDB Atlas M0** (managed database cluster) | **DBaaS** — a fully managed **PaaS** database. Atlas handles the servers, replication, backups and patching; we get a connection string and use the official MongoDB driver. | Render wipes its local disk on every restart and keeps no persistent disk on the free plan, so persistence **must** be external. Atlas keeps hosts, VMs, settings and the event log across any number of redeploys and cold starts. |
| **Storage (objects / files)** | **Not used.** There are no user uploads; static assets come from GitHub → Vercel's CDN, and all records live in MongoDB. | — | — | Adding object storage would add a service without adding a feature; the problem statement explicitly says object storage is not needed. |
| **Code** | Public GitHub repository (`backend/`, `frontend/`, `docs/`). | **GitHub Free** | **SaaS** | Source control and the deploy trigger for both Vercel and Render. |
| **Optional AI bonus** | Plain-English → VM sizing (`POST /api/ai/interpret`). | **Hugging Face Inference API** (free, card-free) when `HF_TOKEN` is set; built-in deterministic parser otherwise. | **SaaS** (model inference API) | Innovation marks only; the feature always works without a token, so there is no hard dependency on a third party. |

**What "the product" is.** From a tenant's point of view NimbusLab is an **IaaS-style console** — on-demand self-service VMs, resource pooling across hosts, multi-tenancy, measured service and elasticity are all emulated in software. The cloud building blocks underneath it (Vercel, Render, Atlas) are consumed as **PaaS / DBaaS**, which is exactly why the deployment is small and free.

### How the pieces fit

- **Request flow:** Browser (SPA on Vercel) → `fetch` JSON over HTTPS with `Authorization: Bearer <token>` → Render's proxy → Express route → auth middleware → engine → MongoDB Atlas → append-only `events` entry → JSON response → the SPA re-renders. Every mutating request is written to Atlas before it returns; nothing important is cached in the process.
- **Stateless API:** login issues an **HMAC-SHA256 signed token** (`sub`, `username`, `role`, `tenantId`, `displayName`, 12 h expiry) using `JWT_SECRET`. Any API instance can verify it without a session store. The only in-memory items are the opportunistic background timers and a monotonic clock hint (`nextTs()` = `max(Date.now(), last + 1)`), so timestamps stay strictly increasing even across restarts. Background jobs — heatmap sampler every 20 s and auto-scale tick every 15 s — write their results to Atlas and simply resume after a sleep/cold start.
- **Placement engine** (`backend/src/engine.js`):
  - *First-Fit* walks `host-1 → host-4` and takes the first host with enough free vCPU **and** RAM.
  - *Best-Fit* (default) places the VM where the normalised leftover capacity after placement is smallest, preferring hosts that are already powered on.
  - A host fits when `free.vCPU ≥ vCPU` and `free.RAM ≥ RAM`. If nothing fits, the API replies **409** with `error`/`reason` = `no host has <X> GB free RAM` (RAM is checked first because it is never overcommitted) or `no host has <X> vCPU free`, plus a `detail` line with the largest free capacity, and records a `vm.create.rejected` event.
  - A Stopped VM releases its vCPU and RAM but keeps its `hostId`. Restarting on a host that no longer has room auto-migrates the VM (First-Fit → try the other hosts in order; Best-Fit → tightest fit among other hosts) and logs both `vm.start` and `vm.migrate` — or rejects the restart with the exact reason and keeps the VM Stopped.
- **Live migration:** `PATCH /api/vms/:id {action:"migrate", targetHostId}` is admin-only, checks the target host has room for the VM's full vCPU + RAM (waking a powered-off target if needed), updates `hostId`, logs `vm.migrate` with `fromHostId`/`toHostId`, and never touches billing periods.
- **Metering and billing:** every lifecycle change appends to `events`. `GET /api/tenants/:id/bill` folds that tenant's events in `ts` order: `vm.start` opens a Running period, `vm.stop` / `vm.terminate` closes it, and a still-open period is priced up to "now". Cost = `vCPU × hours × ₹3 + GB × hours × ₹0.50`, rounded per period and totalled. Time spent Stopped, or time since creation, is never billed; migrations never split a period.
- **Bonus features** (`backend/src/bonus.js`):
  - *Consolidation:* First-Fit-Decreasing packs Running VMs into the lowest-numbered hosts; Stopped VMs are parked on the least-loaded active host; empty hosts are marked `off` (`host.power_off` events). Energy saved = hosts off × 250 W, with kWh accumulated in `events` (`host.power_off` / `host.power_on`). Creating a VM can wake a powered-off host (`host.power_on`).
  - *Auto-scaling groups:* a template (tenant, image, vCPU, RAM, min/max count, threshold, band) plus a simulated average-CPU load. A 15 s tick random-walks the load for simulated groups and evaluates: load above threshold adds a VM from the template (or logs `autoscale.scale_up_rejected` with the placement reason); load below `threshold − band` terminates the newest auto-created VM. The Optimise page can pin a load (Surge 90% / Calm 10%) to trigger a scale decision immediately, bypassing the 2-tick cooldown.
  - *Heatmap:* the sampler stores each host's CPU/RAM utilisation every 20 s (capped at 4 000 samples); `GET /api/heatmap?bucketMinutes=30&hours=24` buckets them for a 4-row × N-column grid.
  - *AI sizing:* `POST /api/ai/interpret {prompt}` asks a free Hugging Face chat model when `HF_TOKEN` is configured and falls back to a transparent rule-based parser (students count → vCPU/RAM table, ML workloads get extra vCPU and 1.5× RAM, keywords pick the OS image). It only suggests — creation still goes through the normal validation and placement.
- **Security and tenancy:** passwords are hashed with `scrypt` + per-user salt; tokens are HMAC-signed and verified on every `/api/*` call; tenant accounts are forced to their own `tenantId` on create, list, bill, events and auto-scaling routes; admin-only routes are guarded by `requireAdmin`. CORS is restricted through `CORS_ORIGINS` (wildcard only if unset). No secret is in the repository — `.env.example` lists variable **names** only.
- **HTTP errors:** validation failures return `400 {error}`; tenant isolation failures `403`; missing resources `404`; state conflicts and placement/restart/migration rejections `409` with a human-readable reason the UI shows verbatim.

### Repository layout

```
Cloudproject/
├─ backend/
│  ├─ src/
│  │  ├─ config.js     ← ALL system parameters (page 1 values) live here
│  │  ├─ db.js         ← MongoDB connection (Atlas in production; in-memory MongoDB for local dev only)
│  │  ├─ seed.js       ← idempotent first-boot seed: 4 hosts, 4 tenants, 5 users, settings
│  │  ├─ auth.js       ← scrypt password hashes, HMAC-SHA256 tokens, route guards
│  │  ├─ engine.js     ← placement, lifecycle, live migration, event log, billing
│  │  ├─ bonus.js      ← consolidation, energy, auto-scaling groups, heatmap
│  │  ├─ ai.js         ← optional Hugging Face call + transparent heuristic fallback
│  │  ├─ app.js        ← Express app: CORS, JSON, routes, static frontend, error handler
│  │  └─ server.js     ← boot: DB → indexes → seed → timers → HTTP listen → graceful shutdown
│  ├─ test/api.test.js ← end-to-end API test suite (146 checks)
│  ├─ .env.example     ← environment variable names only
│  └─ package.json
├─ frontend/           ← deployed as-is to Vercel (no build step)
│  ├─ index.html
│  ├─ config.js        ← window.NIMBUS_CONFIG.apiBase (set to the Render URL for split deployment)
│  ├─ vercel.json      ← cache + security headers
│  ├─ css/styles.css
│  └─ js/              ← api.js, util.js, components.js, views-*.js, app.js (hash router, polling)
├─ docs/
│  ├─ architecture.svg / architecture.png
│  └─ DEMO.md          ← 2–3 minute demo video script & viva checklist
├─ render.yaml         ← Render Blueprint (free plan) for the backend
├─ .gitignore
└─ README.md
```

---

## 4. Proof of zero cost

Only free plans are used. No credit or debit card was entered on any platform, no paid plan or pay-as-you-go plan was started, no trial credits were consumed, and no resource is billed on overage.

| Service | Plan | What the free plan gives us | What happens at the limit | Cost |
|---|---|---|---|---|
| **Vercel** (frontend + CDN) | Hobby | Static hosting for `frontend/`, global CDN, HTTPS, ~100 GB fast data transfer / month | The project **pauses**; it is never billed | **₹0** |
| **Render** (backend API) | Free Web Service | 750 instance-hours / month, 512 MB RAM, HTTPS, deploys from GitHub, health check on `/health` | Sleeps after 15 min idle and wakes in ~1 min; disk is wiped on restart (we store nothing there) | **₹0** |
| **MongoDB Atlas** (database) | M0 | 512 MB storage, shared cluster, free forever, one cluster per project | Hard 512 MB / transfer limits — nothing is charged | **₹0** |
| **Hugging Face Inference API** (optional AI) | Free | Chat completions for `POST /api/ai/interpret` when `HF_TOKEN` is set | The endpoint silently falls back to the built-in parser | **₹0** |
| **GitHub** (code + deploy trigger) | Free | Public repository, commits from the student's own account | — | **₹0** |
| **Google Fonts** (Archivo, JetBrains Mono) | Free | Web fonts served from Google's CDN | System fonts are used if unreachable | **₹0** |
| Object storage | — | Not needed and not used | — | **₹0** |

**No card was entered, no paid plan was started.** The local development fallback (an in-memory MongoDB started only when `MONGODB_URI` is unset outside production) is part of the open-source `mongodb-memory-server` dev dependency and is never used on Render, where `MONGODB_URI` points at Atlas.

> **Note for the 7-day evaluation window:** Render's free service sleeps after 15 idle minutes. Opening the app once a day (and clicking the login demo buttons) keeps it warm; the first request after a sleep can take ~1 minute (cold start), then the SPA loads normally.

---

## 5. Scaling to 800 users

**The load.** 800 students using the console at the same time means roughly: a login burst at the start of a lab slot, 800 open dashboards refreshing every 10 s (the frontend re-fetches the current view every 10 s, and pauses when the tab is hidden, a modal is open or an input is focused), i.e. **~80 read requests/second** at steady state, plus write bursts (VM create / start / stop / terminate / auto-scale ticks). Each admin dashboard refresh reads `hosts` + all active `vms` + recent `events`.

**What happens today, and what fails first**

1. **Render's single free instance (first to fail).** One process on a 0.1-CPU share with 512 MB RAM is the first bottleneck. After 15 minutes idle the instance sleeps, so the first students of a new lab slot wait ~1 minute for a cold start. Once awake, Node's single event loop can serve only tens of requests per second alongside MongoDB round-trips; beyond that the queue grows, latency climbs past Render's proxy timeout and requests come back as 502/504. The static frontend on Vercel's CDN, by contrast, does not notice 800 users at all.
2. **MongoDB Atlas M0 (second to fail).** Every API request hits Atlas: `getHostsWithUsage()` reads all hosts and all active VMs, then filters in the API process. On M0 the CPU and IOPS are shared with other tenants, so the polling storm turns into slow queries and connection-pool waits; the 10 GB-per-7-days transfer allowance and 512 MB storage also come under pressure (the `events` collection grows forever, and a bill folds a tenant's whole event log on every request).
3. **Correctness under multiple instances (latent).** `createVm()` reads host usage and then inserts the VM without a transaction. Inside one Node process the steps are effectively serialised, but if the API were simply duplicated behind a load balancer, two simultaneous creates on different instances could both see the same free RAM and over-allocate a host.
4. **Storage caps.** The heatmap is capped at 4 000 samples, but `events` grows by one document per action; M0's 512 MB is a hard limit, and every bill currently costs O(events of that tenant).

**How elasticity handles it**

The app is written **stateless** for exactly this reason: signed tokens instead of server sessions, and every read/write goes to Atlas. That makes horizontal scaling a matter of adding capacity, not rewriting the app:

- **Elastic frontend (already):** static files on Vercel's CDN scale automatically and cost nothing — 800 or 8 000 users are served from edge caches.
- **Elastic API:** because the process holds no state, add instances behind a load balancer (Render autoscaling / multiple services, or move the same Express app into **serverless functions** such as Vercel Functions or Cloud Run, which create instances on demand and scale to zero when idle). In practice the first fixes are cheaper than more instances: pause polling when the tab is hidden (already done), lengthen the interval or serve `ETag`/`304` responses, cache the host snapshot for a few seconds, and return only the fields the current screen needs. Cutting 80 req/s of polling to ~10 req/s of cached reads is what makes a free-tier backend survive a lab slot.
- **Atomic placement:** with more than one API instance, make placement a MongoDB transaction (or an optimistic `findOneAndUpdate` that reserves capacity on the chosen host document and retries if the guard fails). The client contract does not change; only `createVm()`/`migrateVm()` need the reservation step.
- **Elastic database:** M0 is the hard free-tier ceiling. Beyond it, the same code runs unchanged on a larger Atlas cluster with a replica set and read replicas for dashboards; bills move from fold-on-read to incrementally materialised per-VM totals (updated on `vm.start`/`vm.stop`), and `events` is archived in time buckets. Indexes already exist on `vms.tenantId`, `vms.hostId`, `events.{tenantId, ts}`, `events.ts`, `utilization.ts` and `users.username`.
- **Honest summary for the viva:** at 800 simultaneous users the free tier does not fail because the design is wrong — it fails at the *capacity* of one free Render instance and a shared M0 cluster, right after the cold start. The stateless API, CDN frontend and external database mean the fix is purely elastic scale-out (more instances or serverless functions) plus atomic placement and less polling; no code depends on being a single process.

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

- **Database locally:** if `MONGODB_URI` is empty (and `NODE_ENV` is not `production`), the API starts a temporary in-memory MongoDB (`mongodb-memory-server`, dev dependency) and seeds it on boot. The first run downloads the MongoDB binary. To use your real Atlas cluster locally, put its connection string in `backend/.env`; data then persists exactly as in production.
- **Production mode always uses Atlas:** with `NODE_ENV=production` and no `MONGODB_URI`, `db.js` refuses to start ("MONGODB_URI is required in production") — the in-memory fallback can never be used in production.
- **Run the test suite** (spawns its own server on port 4399 with an in-memory database):

```powershell
cd backend
$env:TEST_PORT = '4399'
node test/api.test.js        # → ==== 146 passed, 0 failed ====
```

### Environment variables (`backend/.env.example`)

`.env.example` lists **names only**; copy it to `.env` for local use, or enter the values in Render's dashboard. The real `.env` is git-ignored.

| Variable | Required? | Default | Purpose |
|---|---|---|---|
| `MONGODB_URI` | **Yes in production** | — (in-memory DB locally) | MongoDB Atlas M0 SRV connection string, including a database user and password |
| `MONGODB_DB` | No | `nimbuslab` | Database name inside the cluster |
| `JWT_SECRET` | **Yes in production** | dev placeholder | Long random string used to HMAC-sign login tokens |
| `ROLL_NO` | **Yes** | `YOUR_ROLL_NO` | University roll number returned by `GET /health` |
| `COMMIT_SHA` | No | `dev` (Render sets `RENDER_GIT_COMMIT` automatically) | Commit hash returned by `GET /health`; set it to override |
| `PORT` | No | `4000` | HTTP port (Render supplies its own) |
| `CORS_ORIGINS` | Recommended | `*` | Comma-separated origins allowed to call the API, e.g. `https://nimbuslab.vercel.app` |
| `ADMIN_PASSWORD` | No | `admin123` | Overrides the demo admin password used when seeding the first admin user |
| `HF_TOKEN` | No (AI bonus only) | empty | Free Hugging Face token; when set, `/api/ai/interpret` calls the model |
| `HF_MODEL` | No | `meta-llama/Llama-3.1-8B-Instruct` | Hugging Face chat model used when `HF_TOKEN` is set |
| `HOST_COUNT`, `HOST_CORES`, `HOST_RAM_GB`, `CPU_OVERCOMMIT` | No | `4`, `16`, `32`, `1.5` | Override the system parameters in `config.js` |
| `RATE_VCPU`, `RATE_RAM` | No | `3`, `0.5` | Override the billing rates (₹ per vCPU-hour, ₹ per GB-hour) |
| `USE_MEMORY_DB` | Local only — **never in production** | unset (`true` locally when no URI) | Force the in-memory MongoDB fallback |

### Deploy for free (≈ 15 minutes)

1. **MongoDB Atlas M0** — create a free cluster → *Database Access*: add a user → *Network Access*: allow `0.0.0.0/0` → copy the SRV connection string. It goes into `MONGODB_URI`.
2. **Backend on Render** — *New → Blueprint* → pick the GitHub repo; Render reads [`render.yaml`](render.yaml) from the repo root (root directory `backend`, build `npm ci --omit=dev`, start `npm start`, health check `/health`, plan `free`). Fill `MONGODB_URI`, `ROLL_NO`, `CORS_ORIGINS` (your Vercel URL, or `*`), optionally `HF_TOKEN`; `JWT_SECRET` is generated by Render. Open `https://<your-service>.onrender.com/health` → `{"roll_no":"…","problem":1,"commit":"…"}`. (Manual equivalent: Web Service → root dir `backend`, build `npm ci --omit=dev`, start `npm start`, add the same env vars.)
3. **Frontend on Vercel** — *Add New → Project* → pick the repo → **Root Directory `frontend`**, framework preset *Other*, no build command, output directory `.`. Deploy. Then point it at the API using **either** option:
   - open `https://<your-app>.vercel.app/?api=https://<your-service>.onrender.com` once — the URL is remembered in `localStorage`, no redeploy needed; or
   - set `apiBase: "https://<your-service>.onrender.com"` in `frontend/config.js` and redeploy.
4. Open the Vercel URL, sign in with a demo account, and confirm the **commit** on `/health` is the commit you deployed.

### API endpoints

Base URL: `https://<your-service>.onrender.com` (or `http://localhost:4000` locally). All `/api/*` routes except `/api/meta` and `/api/auth/login` need `Authorization: Bearer <token>`. Errors are JSON: `{ "error": "…" }` (plus `rejected`, `policy`, `reason`, `detail` on placement rejections).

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
| `PATCH /api/settings` | Admin | `{ placementPolicy: "best-fit" \| "first-fit" }` | Switch placement policy (persisted, event logged) |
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
curl https://<your-service>.onrender.com/health

TOKEN=$(curl -s -X POST https://<your-service>.onrender.com/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"admin123"}' | jq -r .token)

curl -H "Authorization: Bearer $TOKEN" https://<your-service>.onrender.com/api/hosts

curl -X POST https://<your-service>.onrender.com/api/vms \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"python-lab-01","tenantId":"cse-lab","vcpu":4,"ramGB":8,"image":"ubuntu-24.04"}'

curl -X PATCH https://<your-service>.onrender.com/api/vms/<vmId> \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"stop"}'

curl -X PATCH https://<your-service>.onrender.com/api/vms/<vmId> \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"migrate","targetHostId":"host-2"}'

curl -H "Authorization: Bearer $TOKEN" https://<your-service>.onrender.com/api/tenants/cse-lab/bill
```

`PATCH /api/vms/{id}` accepts `start`, `stop`, `terminate` and `migrate`; `GET /api/hosts` and `GET /api/tenants/{id}/bill` are the other routes the problem statement names explicitly, and all four are implemented exactly at those paths.

---

## 7. Important links

Replace the bracketed placeholders after deploying — evaluators open these directly.

| | Link |
|---|---|
| **Live demo (frontend, Vercel)** | **[https://YOUR-APP.vercel.app](https://YOUR-APP.vercel.app)** |
| **Backend `/health`** | **[https://YOUR-SERVICE.onrender.com/health](https://YOUR-SERVICE.onrender.com/health)** |
| **GitHub repository (public)** | **[https://github.com/YOUR-USERNAME/nimbuslab](https://github.com/YOUR-USERNAME/nimbuslab)** |
| **Demo video (2–3 min, unlisted YouTube / Drive)** | **[https://youtu.be/XXXXXXXXXXX](https://youtu.be/XXXXXXXXXXX)** |
| Architecture diagram | [`docs/architecture.png`](docs/architecture.png) · [`docs/architecture.svg`](docs/architecture.svg) |
| Test login for evaluators | `admin` / `admin123` (admin) · `cse-lab` / `lab123` (tenant) — demo buttons are on the login screen |
| Demo script & viva checklist | [`docs/DEMO.md`](docs/DEMO.md) |

---

## 8. Declaration

I declare that this work is my own individual work, done during the 48 hours of Cloud Hackathon 2026, and I can explain every part of it. No code was copied from another student, and all secrets live in platform environment variables, never in this repository.

**AI tools used, and what for:** _[edit this list to match exactly what you used]_ an AI coding assistant (OpenCode coding agent, DeepSeek V4.1 Flash model) was used to help generate the Express API, the frontend views, the end-to-end tests, the architecture diagram and draft this README, and to review code; all design decisions and the final submitted code were reviewed and are understood by me. [Add any other tools, or write "None" if not applicable.]

**Signature:** [Your Full Name] · [Your Roll Number] · [Date]

---

### Appendix — demo walkthrough (what evaluators will see)

See [`docs/DEMO.md`](docs/DEMO.md) for a timed 2–3 minute recording script and a viva checklist (what to change live, what to expect, and where each feature lives in the code).
