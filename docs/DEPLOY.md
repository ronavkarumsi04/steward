# Deploying Steward

Steward is two halves with very different hosting needs:

| Half | What it is | Where it can run |
| --- | --- | --- |
| **Web** (`apps/web`) | Next.js 16 app. Server components call the API; the browser talks to the API through a same-origin `/api/v1/*` rewrite, so cookies stay first-party. | **Vercel** under an eligible plan, or the `web` container. Hobby is restricted to non-commercial personal use; it is not a free commercial-launch entitlement. |
| **Backend** (`apps/api`, `apps/worker`, Postgres + pgvector, Redis, Temporal) | Long-running processes. The worker holds open gRPC streams to Temporal and runs agent steps that take minutes; Temporal itself needs a database and a server process. | Any always-on Linux host with Docker (a $0 Oracle Cloud *Always Free* ARM VM, a Hetzner CX22, Fly.io machines, a home server) — **not** Vercel functions. |

The recommended free/cheap topology:

```
Browser ──HTTPS──▶ Vercel (Next.js)  ──/api/v1 rewrite──▶ https://api.example.com (Caddy, auto-TLS)
                                                               │
                                                               ├─ api      (Hono)
                                                               ├─ worker   (Temporal worker)
                                                               ├─ temporal (server + UI, loopback only)
                                                               ├─ postgres (pgvector, loopback only)
                                                               └─ redis    (loopback only)
```

Everything below assumes you own a domain and can create two DNS records (`app.` for Vercel, `api.` for the backend host).

For the current free-only constraint, read [Free hosting qualification](FREE_HOSTING.md). Oracle allocation,
ARM compatibility, recovery and the commercial web-hosting entitlement remain unverified. Do not use a
sleeping web service or trial credit as evidence of a free persistent execution engine.

---

## 1. Backend host

### 1.1 Provision

- Any x86-64 or arm64 Linux VM with ≥ 2 vCPU / 4 GB RAM, Docker Engine ≥ 24 and the Compose plugin.
- Open inbound TCP **80** and **443** (and UDP 443 for HTTP/3, optional). Leave everything else closed — the compose file binds Postgres, Redis, Temporal and the API to `127.0.0.1` only.
- Point `api.example.com` (an `A`/`AAAA` record) at the VM.

### 1.2 Configure

```sh
git clone https://github.com/ronavkarumsi04/steward.git && cd steward
cp .env.example .env
```

Edit `.env`. Values that **must** change from the example:

| Variable | Set to |
| --- | --- |
| `NODE_ENV` | `production` |
| `STEWARD_MASTER_KEY` | `openssl rand -hex 32` — encrypts every provider key and integration secret at rest. Losing it means re-entering all keys. Back it up separately from the database. |
| `SESSION_SECRET` | `openssl rand -hex 32` |
| `POSTGRES_PASSWORD` | a long random password (used by compose to build `DATABASE_URL`) |
| `APP_URL` | `https://app.example.com` — the public web URL. Used for CORS, cookie `Secure`, and the links inside invitation / password-reset emails. |
| `API_URL` | `https://api.example.com` |
| `API_DOMAIN` | `api.example.com` — Caddy requests a Let's Encrypt certificate for this name. |
| `ACME_EMAIL` | your email, for certificate expiry notices (optional but recommended) |
| `TRUST_PROXY` | Set `true` only behind a trusted proxy. Authenticated `STEWARD_PROXY_SECRET` handoffs take precedence. Otherwise Vercel's `x-vercel-forwarded-for` is honored **only when the API itself runs on Vercel** (`VERCEL` set), followed by `X-Forwarded-For`, then `x-real-ip`. Without proxy trust, unauthenticated forwarded headers are ignored and the socket address is used (or `local` for embedded requests without connection info). |
| `TRUST_PROXY_HOPS` | Defaults to `1`: select this entry from the **right** of `X-Forwarded-For`. Use `1` for direct callers through single-hop Caddy. Unsigned Vercel → external-Caddy rewrites may need `2`; confirm the actual chain per deployment. Passing `x-vercel-forwarded-for` alone does not authenticate requests to an external API. Prefer the shared-secret handoff below. |
| `STEWARD_PROXY_SECRET` | Optional, no default. Set the same long random secret on the **Vercel web project and API host**. The web strips caller-supplied handoff headers and sends its edge-derived client IP plus this secret; the API verifies the secret with a timing-safe comparison. Keep it server-only, never `NEXT_PUBLIC_*`. On Vercel the web uses `x-vercel-forwarded-for` or the first edge-set XFF entry; outside Vercel it signs only a request IP when available, never arbitrary XFF. |
| `REQUIRE_EMAIL_VERIFICATION` | Opt-in; defaults to `false` in **all environments**. Enable on the API only after a Resend sender domain is verified and `PLATFORM_EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `PLATFORM_EMAIL_FROM` are configured there. Public self-serve signup then sends a 24-hour link and creates no session until verified. Bootstrap owners are exempt; invitation signup proves the address. |
| `ALLOW_SIGNUP` | `false` (also the production default). The first owner can bootstrap; later accounts require an invitation. Set `true` only when public registration is intended. |
| `PLATFORM_EMAIL_PROVIDER` / `PLATFORM_EMAIL_FROM` / `RESEND_API_KEY` | see §3 |
| `SANDBOX_PROVIDER` | `none` unless you have a dedicated Docker host for agent code execution (see §5) |

The current production topology is a Vercel web app with `EMBEDDED_API=false`, rewriting `/api/v1/*`
to `https://193-122-211-233.sslip.io`, an external API behind `infra/caddy/Caddyfile`. That Caddy has
no `trusted_proxies` configuration and the API origin is directly reachable from the internet.
Recommended configuration: the same `STEWARD_PROXY_SECRET` on Vercel and the API; `TRUST_PROXY=true`
and `TRUST_PROXY_HOPS=1` on the API for direct-to-Caddy callers. Do not set `VERCEL` on that external
API host. Until the secret is configured, requests still work using the normal proxy/socket fallback,
but web-proxied users may share a proxy bucket. Production has no verified Resend sender yet: leave
`REQUIRE_EMAIL_VERIFICATION` off until the sender and API mail configuration above are ready.

`CORS_ORIGINS` is only needed if you serve the web app from more than one origin (e.g. a Vercel preview domain): comma-separated list of extra origins.

### 1.3 Run

```sh
docker compose --profile backend up -d --build
docker compose --profile backend logs -f api caddy
```

The `backend` profile starts Postgres, Redis, Temporal, the API, the worker and Caddy. The API applies migrations on start (`RUN_MIGRATIONS_ON_START=true`). Within a minute Caddy has a certificate and:

```sh
curl https://api.example.com/health
# {"ok":true,"version":"0.1.0","commit":"unknown","db":"ok","temporal":"connected"}
```

`commit` is the field §2.4 describes: an image that was built with `GIT_COMMIT_SHA` (a `--build-arg`) names its commit, and one that was not says `unknown` rather than guessing.

Caddy is configured (`infra/caddy/Caddyfile`) with `flush_interval -1` and no read/write timeouts on the upstream so Server-Sent Events (`/v1/.../events`) and long approval polls stream through unbuffered.

### 1.4 Operate

| Task | Command |
| --- | --- |
| Upgrade | `git pull && docker compose --profile backend up -d --build` (migrations are forward-only and run on API start; run `pnpm db:migrate` out of band if you set `RUN_MIGRATIONS_ON_START=false`) |
| Roll back | `git checkout <previous-tag> && docker compose --profile backend up -d --build`. Schema migrations are additive, so an older API keeps working against a newer schema for one release. |
| Back up | Follow [Backup and Disaster Recovery](compliance/BACKUP_AND_DR.md): non-TTY database archives, coordinated Temporal persistence, the actual artifact volume, and separately held master-key versions. Verify a scratch restore before trusting the backup. |
| Restore | Follow [Backup and Disaster Recovery](compliance/BACKUP_AND_DR.md#4-restoring) to restore and verify the application database and Temporal persistence in scratch first. |
| Rotate the master key | Set the new `STEWARD_MASTER_KEY` and put the old one in `STEWARD_PREVIOUS_MASTER_KEYS` (`{"<keyId>":"<old hex>"}`; the key id is the first 8 hex chars of `sha256(rawKeyBytes)`: `echo -n "<old hex>" | xxd -r -p | sha256sum | cut -c1-8`). Restart. Existing secrets stay readable with the old key; anything saved from now on uses the new key. Keep the old key listed until every provider key has been re-saved. |
| Temporal UI | Bound to `127.0.0.1:8233`; reach it with `ssh -L 8233:127.0.0.1:8233 user@host`. |
| Logs | JSON (pino) on stdout: `docker compose logs -f api worker`. Point `OTEL_EXPORTER_OTLP_ENDPOINT` at a collector for traces. |

Worker crashes and restarts are safe — runs are Temporal workflows and resume from their last completed activity (`pnpm verify:boot` exercises a SIGKILL mid-run).

#### Availability versus execution readiness

`GET /health` answers whether the UI/API database is reachable. It reports Temporal as `disabled`,
`unavailable`, or `connected` using a live namespace RPC, rather than the existence of a client object.
A healthy UI can still be unable to execute work.

`GET /ready` returns 200 only when the database and Temporal namespace answer and both workflow and
activity queues report a poller seen within 90 seconds. It returns 503 for a disabled engine, a failed RPC,
or an idle queue. Both responses forbid caching. These are bounded dependency checks; poller presence is
an operational signal, not proof of an agent's model credentials, available capacity, browser installation,
or a completed workflow. A crashed worker can remain visible until that 90-second window expires.

The API retries a failed boot connection every 30 seconds. Requests also drive retries after the cooldown,
because serverless platforms can suspend timers. The SDK bounds each attempt with
`TEMPORAL_CONNECT_TIMEOUT_MS`; in-flight attempts are shared and connections are closed on shutdown.
An existing SDK connection handles later transport reconnection. Approval signalling uses the current
connection, so a recovered boot restores that path too.

For an embedded deployment, `/ready` is rewritten to the same API runtime as `/health`. Run
`REQUIRE_EXECUTIONS=1 pnpm hosted:check` to require execution readiness in addition to the UI smoke.
The daily and deployment checks require readiness by default, unless `REQUIRE_EXECUTIONS=0` is
set for an explicitly UI-only deployment. Production agent execution remains **UNVERIFIED** until
a hosted run is exercised with real model credentials, required approvals, and its persisted audit trail.

Configuration now validates key lengths/formats, URL schemes, empty values, pool bounds, and boolean
settings before connecting. `DATABASE_POOL_MAX` applies to the runtime pool (including embedded hosts),
and new database connections have a three-second acquisition timeout. Console mail does not log message
bodies or bearer links. In production it reports delivery unavailable; configure Resend to deliver mail.
Embedded startup failures return a fixed 503 message, without raw environment/provider errors.

### 1.5 Managed alternatives

Any piece can be swapped for a managed service by changing the URL in `.env` and removing the service from the profile:

- **Postgres**: Neon, Supabase, Railway (all have free tiers; enable the `vector` extension). Set `DATABASE_URL`.
- **Redis**: Upstash. Set `REDIS_URL` (use the `rediss://` TLS URL).
- **Temporal**: [Temporal Cloud](https://temporal.io/cloud). Set `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, and either `TEMPORAL_API_KEY` or the `TEMPORAL_TLS_*` mTLS paths (see `.env.example`).
- **API + worker**: Fly.io machines or a Kubernetes cluster using `infra/docker/{api,worker}.Dockerfile`. Keep `API_INTERNAL_URL` on the private network.

For a worker alongside the existing embedded Vercel API, follow [Always-on worker deployment](WORKER_DEPLOYMENT.md).
The worker has private `/health` and `/ready` endpoints (port 4340), validates deployment configuration,
drains on termination and recovers recorded decisions whose approval signal was lost. Production workers
default to migrations off and sandbox disabled unless explicitly configured. The worker image runs as UID
1000; an existing Docker-sandbox deployment needs explicit socket permissions on an isolated execution host.
The full legacy Compose profile mounts Docker on the worker: remove that mount before production use on
the application host. The worker-only manifest deliberately has no socket and keeps browser/sandbox off.

---

## 2. Web on Vercel

1. **Import** `ronavkarumsi04/steward` in Vercel. Set **Root Directory** to `apps/web`. Vercel reads `apps/web/vercel.json`, which pins the framework to Next.js, runs `pnpm install --frozen-lockfile` and `turbo run build --filter=@steward/web...` from the monorepo root, and uses `turbo-ignore` to skip builds that don't touch the web app or its dependencies.
2. **Environment variables** (Production *and* Preview):

   | Variable | Value | Why |
   | --- | --- | --- |
   | `API_URL` | `https://api.example.com` | `next.config.ts` reads this **at build time** to create the `/api/v1/* → API` rewrite. Changing it requires a redeploy. |
   | `APP_URL` | `https://app.example.com` | Canonical URL for Open Graph metadata. Falls back to Vercel's production URL if unset. |

   Do **not** set `API_INTERNAL_URL` on Vercel — there is no private network between Vercel and your VM; the server components use `API_URL` over public HTTPS.

3. **Domain**: add `app.example.com` in Vercel → Domains and create the CNAME it shows you.
4. **Deploy**. Vercel builds on every push to `main`; PRs get preview URLs. If you want previews to be able to log in, add each preview origin (or `https://*-yourteam.vercel.app` won't work — CORS needs exact origins) to `CORS_ORIGINS` on the backend, or test previews against a staging backend.

`next.config.ts` disables Next's `standalone` output when `VERCEL=1` is present (Vercel produces its own serverless bundle) and keeps it for the Docker image. Security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`) are set for every route.

**Assisted pilot (`/pilot`):** Leave the web-only `STEWARD_PILOT_PAYMENT_LINK` unset to show the existing signup waitlist instead of checkout. The API must include the waitlist routes and migration for submissions to work. Do not change `ALLOW_SIGNUP` for the pilot.

Before enabling checkout, get founder approval, activate Stripe payouts, publish the approved paid terms, and require acceptance before payment. Set `STEWARD_PILOT_PAYMENT_LINK` to a Stripe-hosted `https://buy.stripe.com/…` Payment Link for the agreed one-time price and redeploy the web app. Use a test link only in an isolated non-production environment. The link is visible to anyone who visits the page once configured: it is not an invitation check. The team verifies invitations and onboards manually; checkout never provisions accounts. Clear the env var and redeploy to hide checkout, and deactivate the link in Stripe to stop checkout from copies of the URL.

### 2.1 Single-project mode: the API served by the same deployment

If you would rather not run a second host, set `EMBEDDED_API=true` on the Vercel project and the Next
app serves the API itself from `apps/web/src/app/embedded-api/[...path]/route.ts`, which builds the same
runtime the standalone server uses (`apps/api/src/runtime.ts`). The `/api/v1/*` rewrite then points inward,
so the browser, cookies, and CSRF behaviour are identical to the split setup.

| Variable | Value | Why |
| --- | --- | --- |
| `EMBEDDED_API` | `true` | Read **at build time** — it selects the internal rewrite. Changing it requires a redeploy. |
| `API_URL` | omitted | Only used by the external-API rewrite and by `apps/api` for its own URLs. |
| `DATABASE_URL` | `postgresql://…` | See 2.2. |
| `DATABASE_POOL_MAX` | `2` | Each serverless instance holds its own pool; keep it small. |
| `STEWARD_MASTER_KEY`, `SESSION_SECRET` | 32-byte random hex | Encrypts stored credentials and signs sessions. Generate per environment and keep them out of git. |
| `APP_URL` | `https://app.example.com` | Also the only origin the API accepts for state-changing requests, so it must match the deployed URL exactly. |
| `RUN_MIGRATIONS_ON_START` | `false` | Cold starts would otherwise race each other applying the same migration. Apply them from a shell instead. |
| `TEMPORAL_DISABLED` | `true` unless you have Temporal | Without it the instance tries to reach a Temporal endpoint and waits for the connect timeout on every cold start. |

The trade-offs are real: a serverless function is not a long-lived process, so the event stream falls
back to 2-second polling (it is built for that — see `streamEvents` in `apps/api/src/routes/work.ts`), an
SSE connection is closed when the function hits its duration limit and reconnects from its last event
id, and agent runs need a real Temporal endpoint, which this mode does not provide.

#### Historical embedded deployment (not current production)

Before the external-API topology described in §1.2, the hosted instance (Vercel project `steward`, team
`novara-exosystems-projects`) used this embedded configuration: `EMBEDDED_API=true`, `DATABASE_URL` (Supabase project `steward-prod`, reached through the
`aws-0-…` pooler with `uselibpqcompat=true&sslmode=require`), `STEWARD_MASTER_KEY`, `SESSION_SECRET`,
`APP_URL=https://steward-eosin.vercel.app`, `DATABASE_POOL_MAX=2`, `RUN_MIGRATIONS_ON_START=false`,
`TEMPORAL_DISABLED=true`, `BROWSER_PROVIDER=none`, `TRUST_PROXY=true`. Migrations are applied from a checkout with the same
`DATABASE_URL` (`pnpm db:migrate`), never on cold start.

`steward-eosin.vercel.app` is the project's assigned public domain, and it is the only public door: the
`*.vercel.app` system domains (including the per-deployment URLs) stay behind Vercel Authentication, so the
canonical domain is what `APP_URL` names and what a user should be given.

Three things this mode does not have, said out loud rather than implied: email is the console
(`RESEND_API_KEY` unset), so production delivery is unavailable; no invitation/reset link is logged;
Temporal is absent, so a call that would start a run answers `503` with the reason rather than pretending to
start one; and there is no browser, so `BROWSER_PROVIDER=none` is set and a browsing run is refused with the
package's own sentence. That last one was learned the hard way — a serverless bundle carries `playwright-core`
without its files, so `auto`'s probe threw during the API's own start-up and every route answered
`api_unavailable`, including the ones that have nothing to do with a browser; `browserProviderFromEnv` now
turns a missing engine into `DisabledBrowserProvider` rather than an exception that takes the API down.

### 2.2 Managed Postgres (Supabase)

The database is ordinary PostgreSQL. It needs the `vector` and `pgcrypto` extensions, which
`runMigrations()` creates for you. Give the application its own role rather than using the provider's
superuser:

```sql
create extension if not exists vector;
create extension if not exists pgcrypto;
create role steward_app login password '<generated>';
grant create on database postgres to steward_app;   -- the migrator creates its own schema
```

Then apply the schema from the repository (this is also how you apply new migrations later):

```bash
DATABASE_URL='postgresql://steward_app.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?uselibpqcompat=true&sslmode=require' \
  pnpm --filter @steward/db migrate
```

Two details worth knowing before they cost you an afternoon:

- **Use the pooler host, not `db.<ref>.supabase.co`.** New Supabase projects resolve that name to an
  IPv6 address only, and many build and serverless environments have no outbound IPv6.
- **`sslmode=require` alone fails against the pooler** with `self-signed certificate in certificate
  chain` — recent `pg` treats `require` as `verify-full`, and the pooler's CA is not in Node's trust
  store. `uselibpqcompat=true&sslmode=require` keeps the connection encrypted with libpq's semantics.

Because the tables are created by your own role, Supabase's Data API roles (`anon`, `authenticated`) get
no privileges on them — verify, and enable row-level security as well, since table owners are unaffected
by it and future migrations may run as a different role:

```sql
select c.relname, has_table_privilege('anon', c.oid, 'SELECT')
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r';

do $$ declare t record;
begin
  for t in select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r'
  loop execute format('alter table %I.%I enable row level security', t.nspname, t.relname); end loop;
end $$;
```

Steward never uses the Data API, so RLS policies are unnecessary — the absence of grants is the control.

### Why the rewrite instead of calling the API directly?

The browser only ever talks to `app.example.com`. Vercel forwards `/api/v1/*` to the API, so the session cookie the API sets is a first-party cookie on `app.example.com`, `SameSite=Lax` works, and there is no cross-origin CORS/credentials dance. SSE streams pass through Vercel's rewrite layer unbuffered.

---

### 2.3 The build environment is part of the build

A deployment is a build, and a build reads the environment. `next.config.ts` chooses the `/api/v1/*` rewrite
from `EMBEDDED_API` at build time, which means a bundle built with the switch off can never be repaired by
switching it on: the variable has to be part of what distinguishes one build from another. Turborepo's cache
key only includes the variables the build task declares in `turbo.json`, so every variable a build-critical
file reads is named there, and `apps/web/src/lib/build-env.test.ts` reads `next.config.ts`,
`src/lib/server.ts` and `src/app/layout.tsx` off disk and fails when one is missing.

This is not a hypothetical: the first hosted deployment of this repository was a **cache hit** from a build
made before `EMBEDDED_API` existed. The landing page served `200`, and every `/api/v1/*` call answered with
Vercel's `DNS_HOSTNAME_RESOLVED_PRIVATE` page, because the restored bundle still rewrote to
`http://localhost:4000`. Redeploying the same commit with the variable set changed nothing — the cache key was
identical. If a hosted deployment serves pages and no API, check what the build was given (and what it was
keyed by) before checking the network.

### 2.4 Which commit is being served

Check the web bundle and the API separately. In proxy mode, `/health` is served by the API behind
the rewrite and says nothing about which web bundle Vercel is serving.

| Endpoint | What it verifies |
|---|---|
| `/web-version` | The Next build's full commit SHA, baked in from `VERCEL_GIT_COMMIT_SHA` or the web image build arg `GIT_COMMIT_SHA`. Not cached. |
| `/health` | Database health and the same-origin API's short commit SHA; independent of the web build. |
| `/ready` | Temporal and both worker queues are ready, via the API revision reported by `/health`. This does not identify the worker build. |

Run `pnpm hosted:check` from a checkout with full history. It also checks the public app and exercises
same-origin auth and legal endpoints. The web commit must match `EXPECT` (default: HEAD), except an
older ancestor with only non-build changes such as docs. An older API commit is accepted only if it's
an ancestor with no changes to backend inputs. Web app changes don't force a backend redeploy; changes
to the API, worker, shared packages, lockfile or backend infrastructure do. Unknown or incomparable
commits fail. For an independently approved API release, `EXPECT_API=<sha>` adds an exact pin without
relaxing the compatibility check. The CI workflows take it from the repository variable of the same name.

`EXPECT=any` runs the smoke without claiming either component is current; it still requires both to
report a SHA. The daily and deploy workflows require execution readiness by default. Only set the
repository variable `REQUIRE_EXECUTIONS=0` for a deliberately UI-only environment.

Vercel may skip a non-build change via `turbo-ignore`. Its production alias can still be current for
those changes even when the component SHAs differ. If the version is unknown, confirm Vercel exposes
its Git metadata or that the web image was built with a full `GIT_COMMIT_SHA` build arg.

### 2.5 How `main` reaches production

A push to `main` is a release nobody has to remember to make: `.github/workflows/deploy-production.yml` runs
on every push and, whichever of two ways the project can currently move, ends by checking from outside that
production is serving the commit that was pushed. Which of the two runs is the repository variable
`DEPLOY_MODE` — a setting rather than a code path, because that answer changes when a person connects the
project, not when a merge lands:

| `DEPLOY_MODE` | production moves because | needs |
| --- | --- | --- |
| `verify` — the project is connected to the repository | Vercel's own Git integration builds the push | nothing |
| `create` — **the default**, while there is no connection | the workflow asks Vercel for a deployment of that exact commit | the `VERCEL_TOKEN` secret below |

**Connecting the project** is a dashboard act, and there is no API for it: Vercel's `create_git_project` can
only *create* a linked project, which for this repository would mean a second project without `steward`'s
domains, variables or history. Project `steward` → Settings → Git → Connect Git Repository →
`ronavkarumsi04/steward`, Production Branch `main`. Root Directory lives under Build and Deployment and is
already `apps/web` — the existing deployments prove it, since `apps/web/vercel.json`'s `installCommand` begins
`cd ../..` and could only ever run from there. Connecting also brings a preview deployment for pushes to
other branches (in practice one per pull request, behind Vercel Authentication like every non-custom-domain
URL) and a production build per push to `main`, still suppressed by `ignoreCommand` for commits nothing reads
(§2.4). Once it is connected, set `DEPLOY_MODE=verify` (`gh variable set DEPLOY_MODE --body verify`) so that
pushes are not built twice. That flip is also the difference between one build and two: until it is made, a
connected project would be built by its Git integration *and* asked for a deployment by the API route, which
warns without a token but would create a second deployment with one. Nothing in this repository can see
whether the connection exists, which is why the mode is set by hand — and the first push after the connection
is what proves it, with a create step that comes back skipped and a wait step whose pass is either a
deployment Vercel made or, for a push nothing reads, the same unread-file rule.

**Creating the deployment** is what the workflow does while the project is unconnected, through
`scripts/deploy-production.mjs`: `POST /v13/deployments` with a `gitSource` naming
`ronavkarumsi04/steward@main` and the full sha, then the deployment read back until its state means something.
The `commit` that `/health` reports at runtime (§2.4) then comes from that same fact rather than from a second
one kept in step by hand. The request is made with the documented team parameter and, if the token is not
scoped that way, again without it: which of the two a token answers to is not knowable from here, and a first
run should not report a broken token when the token is fine. Whether a commit deserves a build is not decided
here either — the project already answers it — so a deployment that comes back `CANCELED` with
`ignored-build-step` is a **success** and says so, while an `ERROR` (with the build's own message and
inspector link), a cancellation for any other reason, or a deployment still running after fifteen minutes
fails: a run that cannot say production moved does not claim it did. Its outcomes are covered by
`node --test "scripts/*.test.mjs"` (fourteen tests, no token and no network), because this path's failure mode
is silence. The one piece that cannot be committed is the token — Account Settings → Tokens, scoped to the
team that owns the project:

```sh
gh secret set VERCEL_TOKEN
```

**Both ways end in the same check**, and that is the part worth having: after the deploy step the workflow
runs `EXPECT=<the pushed commit> node scripts/hosted-check.mjs` (§2.4), retrying every 30 seconds for up to
twelve minutes while Vercel builds, and fails with the check's own report if production is still not current
for that commit. A merge that changes nothing a build reads passes on the first attempt, because Vercel
ignores those builds and the check treats an ignored build as current; a build-relevant merge that nothing
picks up — no connection, no token, a build that failed — fails the run **in minutes** rather than being found
by the daily run the next morning. The daily run stays single-shot; only this one waits. Without a token the
create step warns and names the command above, while the verdict still comes from that check: as of this
writing production is `9932427` and every merge since changed only docs, workflows and scripts, so the verdict
is a pass — and the workflow's own runs are the record of it: #1 and #2 ran the create step alone (the
token-less warning, and nothing deployed), #3 (the push of `e8f13ca`, eleven seconds) was the first with the
wait step and passed on the first attempt three seconds in, `production is current for
e8f13ca9f9190bb7a1da71f3bd31e7b68e9b498e (attempt 1)`, on the unread-file rule, and #4 rehearsed this route's
verification by hand — dispatched with `DEPLOY_MODE=verify` and `sha=9932427`, the commit production already
served — where the create step came back skipped and the wait step passed on the first attempt with the
check's own words, `ok   the deployment is running 9932427` and `production is current for 9932427 (attempt
1)`. That rehearsal involved no Vercel connection: it is the guard and the check it proves, not the route. The
create step is named for the mode it was read from, so once the variable says `verify` a skipped create step
is what a run log looks like.

Runs are serialized by a `concurrency` group, so two merges landing together cannot finish in the other order
and leave the assigned domain on the older commit. The workflow is deliberately not gated on CI: a flake in an
image build is not a reason to strand production on an older commit, and every commit reaching `main` has
passed CI on its pull request. Both halves run by hand where that is what is wanted: `gh workflow run
deploy-production.yml`, `-f sha=<commit>` to name the commit production should be serving,
`VERCEL_TOKEN=… node scripts/deploy-production.mjs` from a checkout to deploy without storing anything, and
`EXPECT=<commit> node scripts/hosted-check.mjs` to ask the outside question on its own.

## 3. Email (invitations, password reset)

The API sends two kinds of email: organization invitations and password-reset links. Both contain single-use, expiring tokens.

| `PLATFORM_EMAIL_PROVIDER` | Behavior |
| --- | --- |
| `console` (default) | Messages — **including the one-time links** — are written to the API log. Fine for development; in production the API logs a warning at start-up and admins have to copy invitation links out of the UI. |
| `resend` | Delivered through [Resend](https://resend.com). Set `RESEND_API_KEY` and `PLATFORM_EMAIL_FROM` (e.g. `Steward <no-reply@example.com>`). The sender domain must be verified in Resend (add the DKIM/SPF records it gives you) or sends fail with a 4xx that the API logs and surfaces as `emailed: false` on the invitation. |

Resend's free tier (3,000 emails/month, 100/day) covers a small team indefinitely. Nothing in Steward's transactional email depends on Resend-specific features — adding another provider is a ~40-line `Mailer` implementation in `packages/core/src/mailer.ts`.

Password-reset requests always return `202` whether or not the address exists, so the endpoint can't be used to enumerate accounts. Reset links expire after 30 minutes, can be used once, and a successful reset revokes every other session for that user.

---

## 4. Sign-up policy

`ALLOW_SIGNUP` controls public self-registration:

- `true` — anyone can register at `/register`.
- `false` — `/register` shows an *invitation-only* notice. **Exception:** while the database has zero users the first registration is still accepted, so you can bootstrap the owner with `ALLOW_SIGNUP=false` from the start. After that, only people holding a valid invitation link (issued from **Org → Members**, emailed automatically) can create accounts, and only with the invited address.

Recommended: leave it `false`, register yourself, invite your team.

### Capped self-serve signup and waitlist

`ALLOW_SIGNUP` remains the master switch (production default: `false`). Set it to `true`
to enable public self-serve accounts, optionally limited by:

| Variable | Meaning |
| --- | --- |
| `SIGNUP_TOTAL_CAP` | Maximum total public self-serve accounts. |
| `SIGNUP_DAILY_CAP` | Maximum public self-serve accounts created in a UTC calendar day (resets at 00:00 UTC, not a rolling 24 hours). |

Both accept non-negative safe integers; unset/blank means unlimited and `0` means no slots.
Invalid values fail startup. Both caps must have capacity. Pending-email-verification accounts
count immediately. Only users with `signup_source=self_serve` count: existing accounts are
backfilled as `legacy`, and `bootstrap`, `invite`, and `waitlist` accounts are exempt. Counts
are of existing accounts, not a permanent ledger of deleted users. Registration checks and
inserts are serialized transactionally in Postgres. This limits public account creation, not
how many organizations an authenticated user can create.

`GET /v1/auth/config` includes `signupState` (`open`, `closed`, or `capped`), `signupOpen`
(false when closed/capped), and `waitlistEnabled: true`. Registration returns `403 signup_closed`
when the master switch is off, or `403 signup_capped` when a cap is reached. First-user bootstrap
remains available even when signup is closed or capped.

Anyone can `POST /v1/waitlist` with `{ "email": "founder@example.com", "name": "Founder", "note": "Optional context" }`.
Name (120 characters) and note (500 characters) are optional. The endpoint accepts joins even
while signup is open, normalizes email, preserves the first submission on duplicates, and
always returns the same `202 { "ok": true }` for valid submissions without sending mail.
Its independent per-IP bucket allows five requests with refill over five minutes. The stored
reason is `capped` when currently capped, otherwise `closed` (including proactive joins while open).

Authenticated superadmins can `GET /v1/admin/waitlist` for entries with `pending`, `admitted`,
or `registered` status, and `POST /v1/admin/waitlist/:id/admit` to issue or replace an admission.
Admission returns `acceptUrl` and `emailed`. Non-console providers attempt delivery; console
or delivery failure returns `emailed: false`, so share the returned link securely. Reissuing
invalidates the earlier link. Admitted status records issuance, not whether a link has expired.

The link is `${APP_URL}/register?waitlist=<token>` and expires after 14 days. The backend accepts
it as `waitlistToken` on `POST /v1/auth/register`: matching email is required; it bypasses closure
and caps, verifies the address, creates a personal organization, and consumes admission in the
same transaction as account creation. Invalid, expired, or used tokens return `400 invalid_waitlist_token`;
wrong email returns `400 waitlist_email_mismatch`. An invitation and waitlist token cannot be combined.
Only hashes are stored. Admissions are audited as `waitlist.admitted` under the `instance` audit scope.
The web registration page recognizes this query parameter and asks the founder to enter the
admitted email address. Closed/full registration pages offer a waitlist form instead of public
signup. Superadmins can manage admissions at `/app/admin/waitlist` (the Waitlist navigation link).

### Provisioning a founder's own organization

Ordinary member invitations cannot grant the owner role. An instance operator provisions a
founder's organization with no initial members and a seven-day owner invitation. Accepting
the link makes the founder its sole owner, including when `ALLOW_SIGNUP=false`. Existing
users can sign in and accept the same link; new users register with the invited email.

With `DATABASE_URL` and `APP_URL` exported on the API server, run:

```sh
pnpm --filter @steward/api provision:founder --org "Founder Co" --owner-email founder@example.com
# Compiled production app:
node apps/api/dist/cli/provision-founder.js --org "Founder Co" --owner-email founder@example.com
```

The CLI prints the accept URL, requires no superadmin account, and sends no email. Hand the
printed link to the founder securely. It does not grant superadmin privileges.

Alternatively, an authenticated superadmin can call the operator API:

```sh
curl "$API_URL/v1/admin/organizations" \
  -H "Authorization: Bearer $OPERATOR_SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"name":"Founder Co","ownerEmail":"founder@example.com"}'
```

The response contains `organization`, `invitation`, `acceptUrl`, and `emailed`. Email delivery
requires `PLATFORM_EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and a verified
`PLATFORM_EMAIL_FROM`; otherwise hand over the returned link. The operator is not added as
a member. **Superadmins retain read access to all organizations**, and instance-wide operator
privileges still allow administrative access even without membership.

### Waitlist operator CLI

With `DATABASE_URL` exported on the API server (and `APP_URL` for admission):

```sh
pnpm --filter @steward/api waitlist list
pnpm --filter @steward/api waitlist admit --email founder@example.com
# Compiled production app:
node apps/api/dist/cli/waitlist.js list
node apps/api/dist/cli/waitlist.js admit --email founder@example.com
```

Listing prints JSON without admission hashes. Admission prints the accept URL, sends no email,
and requires no superadmin session because the operator already has direct database access.
It cannot re-admit a registered entry or grant superadmin privileges.

The opt-in browser regression runs against an already-running **closed-signup** stack, with an
existing superadmin login. The normal boot harness runs open signup, so this spec is skipped there:

```sh
E2E_WAITLIST=1 E2E_OPERATOR_EMAIL=operator@example.com E2E_OPERATOR_PASSWORD="$OPERATOR_PASSWORD" \
  pnpm --filter @steward/web exec playwright test e2e/waitlist.spec.ts
```

---

## 5. Sandbox (agent code execution)

Agents can run code in Docker containers. In the `backend` profile the worker has the host's Docker socket mounted, which is convenient but means a compromised agent step shares the control-plane daemon. For production either:

- set `SANDBOX_PROVIDER=none` (agents still plan, browse, call tools and integrations — they just can't execute arbitrary code), or
- run a **separate** Docker host and point `SANDBOX_DOCKER_HOST=tcp://sandbox-host:2376` (with TLS) at it, then remove the socket mount from the `worker` service.

See `docs/THREAT_MODEL.md` for the full trust boundaries, and `docs/compliance/README.md` for the
compliance artifacts this deployment is expected to have in place (incident response, vendor register,
records of processing, admin access, backup/DR).

---

## 6. Pre-launch checklist

- [ ] `curl https://api.example.com/health` returns `"db":"ok","temporal":"connected"`
- [ ] `https://app.example.com` loads; register → onboard → create a company works
- [ ] Invite yourself from a second address; the email arrives and the link registers + joins
- [ ] "Forgot password" email arrives; the link resets and signs you in
- [ ] `ALLOW_SIGNUP=false` in `.env`; `/register` shows the invitation-only card
- [ ] Postgres backup cron in place; `.env` (master key) stored in a password manager **separately from the backups**
- [ ] `/legal` loads, and the Terms, Privacy, AUP and DPA render without unresolved `{{placeholders}}`
- [ ] `LEGAL_*` variables set so the documents name the real operator, contact channel, hosting region and subprocessors
- [ ] Support and privacy pages show the intended mailbox. Steward defaults to `stewardhq.support@gmail.com`;
  if a different operator runs the deployment, set `LEGAL_CONTACT_EMAIL` in `.env` and run
  `docker compose --profile app up -d --build --no-deps web` to rebuild the prerendered legal pages.
- [ ] `/legal/subprocessors` lists only vendors this deployment actually uses
- [ ] Registration requires the clickwrap and `agreements` rows are written with version, timestamp and IP
- [ ] `/app/account` exports your own data and `/app/org/<id>/privacy` exports the organization's data (check the manifest lists the exclusions)
- [ ] Deleting a test account removes it, keeps suppression records, and leaves a `privacy_requests` row
- [ ] A marketing email sent through an integration carries a working one-click `List-Unsubscribe` and reaches `/unsubscribe/<token>`
- [ ] SMS is blocked without a recorded consent, and replying STOP revokes it
- [ ] The retention sweep logs on worker boot (expired sessions, tokens, invitations, events, webhook logs)
- [ ] `docs/THIRD_PARTY_NOTICES.md` regenerated after any dependency change (`node scripts/generate-third-party-notices.mjs`)
- [ ] Backup restored into a scratch database at least once; restore time recorded in `docs/compliance/BACKUP_AND_DR.md`
- [ ] Provider keys added under **Org → Providers**; budgets set under **Org → Budgets**
- [ ] `SANDBOX_PROVIDER` decided (§5)

CI (`.github/workflows/ci.yml`) runs lint, typecheck, build, unit/integration tests against real Postgres + Temporal, the production boot verification (`pnpm verify:boot`, including the Playwright golden path), and builds all three Docker images on every push and pull request.
