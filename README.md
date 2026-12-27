# Tomato Live

Order dispatch and live tracking backend for a single-city delivery service. Frontend work is intentionally deferred.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system diagram, environment-variable reference, data model, and design trade-offs.

## Tech stack

- TypeScript, Node.js 20+, Express
- PostgreSQL/PostGIS as the durable source of truth for orders, rider locations, and dispatch
- Redis, BullMQ, and ioredis for async dispatch, offer timers, and shared rate limits
- Socket.IO plus authenticated server-sent events for live tracking
- JWT auth, Zod validation, OpenAPI/Swagger at `/docs`
- Jest and Supertest
- Docker Compose for local PostGIS and Redis

## Phase commits

Keep phases as separate commits; use the commit message shown for each completed phase.

| Phase | Commit message | Scope |
| --- | --- | --- |
| 1 | `Set up Express TypeScript foundation` | API foundation and local services |
| 2 | `Add JWT authentication and API contracts` | Roles, JWT, OpenAPI, evaluation actor hook |
| 3 | `Implement idempotent order lifecycle` | Orders, payment gate, state machine, idempotency |
| 4 | `Add PostGIS rider location ingestion` | Location ping, stale rider policy, spatial query |
| 5 | `Add queued nearest-rider dispatch` | BullMQ offers, timeout and concurrency-safe acceptance |
| 6 | `Add realtime order tracking` | Authenticated tracking, events, ETA |
| 7 | `Verify and process payment webhooks` | Signed, replay-safe payment webhook |
| 8 | `Add order-grounded support endpoint` | Authorized, grounded support answers |
| 9 | `Add dispatch simulator and deployment guide` | Evaluation, simulator, operations/deployment docs |
| 10 | `Add dispatch bonuses and rate limiting` | Surge, batching, and rate limiting bonus |

## Local setup

Requirements: Node.js 20+ and Docker Compose.

```powershell
npm.cmd install
Copy-Item .env.example .env
docker compose up -d
npm.cmd run db:migrate
npm.cmd run dev
```

The API listens on `http://localhost:3000`, PostgreSQL/PostGIS on `localhost:5433`, and Redis on `localhost:6379`. Verify API health at `GET /health`; docs are at `/docs`.

`DATABASE_URL` in `.env.example` should match the host port mapping, `postgres://tomato:tomato@localhost:5433/tomato`. If you changed the local Compose host port, update it to match. Rotate both `JWT_SECRET` and `PAYMENT_WEBHOOK_SECRET` before use outside local development. Keep `.env` private and untracked.

Useful commands:

```powershell
npm.cmd run db:migrate
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd start
```

## API outline

- Auth: `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`
- Orders: `POST /api/orders` (requires `Idempotency-Key`), `GET /api/orders/:id`, `POST /api/orders/:id/status`
- Rider: `POST /api/riders/:id/location`, `GET /api/riders/:id/location`
- Dispatch offers: `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept`
- Tracking: `GET /api/orders/:id/track` (SSE); Socket.IO subscription event `order:subscribe`
- Payments: `POST /api/payments/webhook` with timestamped `X-Signature: t=<unix seconds>,v1=<hex>`
- Support: `POST /api/support/ask`
- Evaluation actors: `POST /api/eval/actors`, disabled unless `EVAL_ACTORS_ENABLED=true`

## Phase 9 — Evaluation, simulator, deployment docs

**Commit:** `Add dispatch simulator and deployment guide`

### Validation commands

```powershell
npm.cmd install
npm.cmd run db:migrate
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run simulate:dispatch -- --riders=100 --orders=300 --duration-seconds=120 --dry-run=true
```

To run the moving-rider 100-rider/300-order dispatch simulation in two minutes, explicitly allow persistent database writes:

```powershell
npm.cmd run simulate:dispatch -- --riders=100 --orders=300 --duration-seconds=120 --write-to-db=true
```

The simulation reports rider movement updates, accepted/assigned orders, duplicate assignments, peak active rider workload during dispatch, and any active workload remaining at the end. Compare the peak with rider capacity to assess the capacity invariant. It prints a unique `sim-*` prefix for safe cleanup.

Dry-run mode validates the requested workload and performs no database writes. The write-enabled simulator creates READY orders and rider locations, moves rider coordinates once per second, dispatches offers, and simulates rider acceptance while measuring assignment safety. The `peakActiveOrdersPerRider` result is sampled during dispatch; `maxActiveOrdersPerRiderAtEnd` is a separate end-state measurement and can be zero after all deliveries complete. It writes persistent rows; inspect and clean only rows with the exact printed `sim-*` prefix after review. Do not use `docker compose down -v` to clean simulator data.

### Evaluation checklist

- Run dispatch integration tests and repeated acceptance-race tests.
- Verify no order is assigned to more than one rider and each rider's active assigned-order count stays at or below `capacity`.
- Verify offers go to the nearest eligible fresh rider, expire after 30 seconds, and stale riders are excluded after 60 seconds.
- Check PostGIS GIST and dispatch indexes with `EXPLAIN (ANALYZE, BUFFERS)` against representative data.
- Review `GET /docs`, error formats, authorization boundaries, and secret configuration before deployment.

### Deployment notes

- Deploy API and the dispatch worker as supervised processes; the API currently starts its BullMQ worker in-process. For horizontal scaling, run one or more worker processes and configure Redis/Postgres connection limits for total replicas.
- Set production `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET`; never use the local example credentials.
- Apply `npm.cmd run db:migrate` as a one-off release step before starting new app versions.
- Terminate TLS at a trusted proxy, restrict database/Redis network access, configure backups and monitoring, and set proxy trust explicitly if the deployment sits behind a reverse proxy.
- `SUPPORT_AI_API_KEY` is optional. When configured, order facts are sent to the configured OpenAI-compatible API; otherwise the endpoint returns deterministic answers from local persisted facts. Account for provider cost and data-sharing policy before enabling it.

## Phase 10 — Bonus dispatch and rate limiting

**Commit:** `Add dispatch bonuses and rate limiting`

- Surge zones use the highest active multiplier covering the restaurant location; the applied multiplier is persisted with the order and total.
- Dispatch attempts to batch exactly two distinct-restaurant READY orders within 1.5 km into one route for a fresh rider with capacity; if no eligible pair/rider is found, it falls back to an individual rider offer.
- API rate limits are shared through Redis with stricter login/register limits. Middleware fails open if Redis is unavailable, logging the issue.

### Validation commands

```powershell
npm.cmd install
npm.cmd run db:migrate
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

## Known implementation boundaries

- Authentication identities remain in-memory in this iteration; restarting the process clears users. Persisting accounts and making admin provisioning production-grade should be addressed before real deployment.
- Restaurant profile/location management is not implemented; dispatch uses `restaurant_locations`, which must be provisioned by seed/admin tooling.
- The optional frontend is deferred.


## Deployment & Evaluation Configuration

1. **Database migrations & build:**
   ```sh
   npm run db:migrate
   npm run build
   npm start
   ```
2. **Environment variables:**
   - `EVAL_ACTORS_ENABLED=true` to enable `POST /api/eval/actors` (seeds `restaurant_locations` and `rider_locations` with `rider_capacity`).
   - `PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test` for HMAC-SHA256 verification on `POST /api/payments/webhook`.
   - `JWT_SECRET` set to a random 32+ character secret.
   - `DATABASE_URL` and `REDIS_URL` pointing to PostgreSQL/PostGIS and Redis.
3. **Live tracking channels:**
   - **SSE:** `GET /api/orders/:id/track` streams `event: snapshot` followed by real-time status, location, and ETA events (supports `Last-Event-ID` replay).
   - **WebSocket (Socket.IO):** Authenticated handshake via JWT (`auth.token` or `Authorization: Bearer ...`), subscribing to authorized `order:<id>` rooms.
4. **Load simulator (100 riders / 300 orders):**
   ```sh
   npm run simulate:dispatch -- --riders=100 --orders=300 --duration-seconds=120 --write-to-db=true
   ```

## Architecture & Concurrency Notes

- **Preventing double assignment:** `offerNextRider` locks the order (`FOR UPDATE`), selects the nearest eligible rider (`FOR UPDATE OF rl SKIP LOCKED`), and enforces one pending offer per order (`rider_offers_one_pending_per_order_idx`). `acceptOffer` re-locks the offer, order, and rider, acquires a per-rider transaction advisory lock (`pg_advisory_xact_lock`), and verifies active workload `< capacity` before assigning `assigned_rider_id`.
- **Accepting after offer timeout:** `acceptOffer` checks `offer.status === 'PENDING' && offer.expires_at > now()`; late accepts return `expired` (`409`), while the BullMQ `expire-offer` delayed job marks the offer `EXPIRED` and enqueues dispatch for the next eligible rider.
- **Scaling location writes:** `POST /api/riders/:id/location` performs a single-row PostGIS upsert into `rider_locations` indexed by a `GIST (location)` spatial index and `last_ping_at DESC` index, excluding riders silent for >60 seconds.

## Test logins

With `EVAL_ACTORS_ENABLED=true`, generate test actors and JWTs in one request:

```sh
curl -X POST http://localhost:3000/api/eval/actors \
  -H "Content-Type: application/json" \
  -d '{"riders":2,"restaurants":1,"customers":1,"near":{"lat":40.7128,"lng":-74.006},"rider_capacity":2}'
```

Or register/log in directly via `POST /api/auth/register` and `POST /api/auth/login` with any email and a 12+ character password (e.g. `customer@example.com` / `safe-password-123`).

## AI usage log

- **AI-assisted development & debugging:** Used AI coding assistants to scaffold Express/TypeScript modules, diagnose Windows PostgreSQL port conflicts and Jest open-handle teardown, add PostgreSQL-backed user persistence, harden concurrent webhook idempotency, and verify the 100-rider / 300-order dispatch simulator.
- **Runtime AI support (`POST /api/support/ask`):** Uses `SUPPORT_AI_API_KEY` (when configured) with strict JSON-fact grounding and deterministic fallback (`fallbackAnswer`) so order status, location, and ETA are never invented.
