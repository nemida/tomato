# Tomato Live

Order dispatch and live tracking backend for a single-city delivery service.

## Tech stack

- TypeScript and Node.js
- Express API
- PostgreSQL with PostGIS as the authoritative store for application data and rider locations
- Redis and BullMQ for asynchronous dispatch jobs and offer timeouts
- Socket.IO for authenticated live tracking and order status events
- JWT authentication and Zod request validation
- OpenAPI documentation at `/docs`
- Jest for unit and integration tests
- Docker Compose for local PostgreSQL/PostGIS and Redis

## Delivery phases

Each phase is intended to be a separate, reviewable commit. Implementations should preserve the API contract and test hooks in the project brief. No phase should be committed until its checks pass.

### Phase 1 — Foundation and local development

**Commit:** `Set up Express TypeScript foundation`

- Initialize the TypeScript/Express project, scripts, linting/formatting, and test runner.
- Add environment configuration with validation, structured logging, and a consistent error response format.
- Add `GET /health` and an API router mount for versioned endpoints.
- Add Docker Compose for PostgreSQL with PostGIS and Redis.
- Document setup, environment variables, and run/test commands.

**Done when:** the service starts with validated configuration, `/health` responds, dependencies can be started locally, and the test suite runs.

### Phase 2 — Authentication, roles, and API contract

**Commit:** `Add JWT authentication and API contracts`

- Add registration/login, password hashing, JWT authentication, and role authorization for customer, restaurant, rider, and admin actors.
- Add input validation and consistent validation/authentication errors.
- Establish OpenAPI documentation at `/docs` and `/openapi.json` with the required endpoint contract.
- Add the opt-in `POST /api/eval/actors` fixture endpoint behind `EVAL_ACTORS_ENABLED=true`.

**Done when:** auth, role, and validation tests pass; protected routes enforce authorization; and the required docs and fixture hook are present.

**Current limitation:** Phase 2 uses an in-memory identity store to establish and test the auth contract. Persistent users and application data move to PostgreSQL in the data-layer phases.

### Phase 3 — Orders, state machine, and idempotency

**Commit:** `Implement idempotent order lifecycle`

- Add order and order-item persistence, including the required `id`, `status`, and `total` fields.
- Implement `POST /api/orders` with `Idempotency-Key` and safe retry semantics.
- Enforce legal state transitions and cancellation rules transactionally.
- Require successful payment before accepting an order.
- Add tests for duplicate requests, invalid transitions, and concurrent updates.

**Done when:** order creation is idempotent and illegal or conflicting transitions are rejected.

### Phase 4 — Rider locations and availability

**Commit:** `Add PostGIS rider location ingestion`

**Validation commands:**

```cmd
npm.cmd install
npm.cmd run db:migrate
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

- Store each rider's latest location and ping time in PostGIS with a GiST spatial index.
- Implement `POST /api/riders/:id/location` with rider ownership checks and coordinate validation.
- Consider riders offline after 60 seconds without a ping.
- Add a radius-bounded nearest available rider query and location-store tests.
- Add `GET /api/riders/:id/location` for the rider themselves or an admin.

**Done when:** location writes update the authoritative record, stale riders are excluded, and nearby queries use the spatial index.

### Phase 5 — Asynchronous dispatch and offers

**Commit:** `Add queued nearest-rider dispatch`

**Validation commands:**

```cmd
npm.cmd install
npm.cmd run db:migrate
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

- Enqueue dispatch when an order transitions to READY; a BullMQ worker handles the assignment workflow outside the HTTP request.
- Offer the order to the nearest fresh rider near the restaurant, using configured radius and rider capacity.
- Implement `GET /api/riders/:id/offers` and `POST /api/riders/:id/offers/:offerId/accept`.
- Expire offers after the configured 30-second timeout and enqueue another dispatch attempt.
- Lock offer/order rows and serialize rider capacity checks to prevent double assignment and over-capacity acceptance.
- Add dispatch repository tests for offer creation, timeout, and concurrent acceptance.

**Done when:** dispatch races cannot assign an order twice or exceed rider capacity, and timed-out offers advance correctly.

### Phase 6 — Realtime tracking and ETA

**Commit:** `Add realtime order tracking`

**Validation commands:**

```cmd
npm.cmd install
npm.cmd run db:migrate
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

- Add authenticated Socket.IO subscriptions scoped to the order's customer, restaurant, assigned rider, or admin.
- Provide `GET /api/orders/:id/track` as an authenticated SSE stream with an initial snapshot, event IDs, reconnect support, and heartbeat.
- Publish status changes and rider location pings through PostgreSQL notifications backed by durable tracking events.
- Calculate ETA from the current rider-to-restaurant distance and a documented baseline speed; omit ETA when location is stale/unavailable.
- Test stream access controls and snapshot/event formatting.

**Done when:** authorized customers receive live status/location events and cannot subscribe to another customer's order.

### Phase 7 — Signed payment webhook

**Commit:** `Verify and process payment webhooks`

**Validation commands:**

```cmd
npm.cmd install
npm.cmd run db:migrate
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

- Implement `POST /api/payments/webhook` using the exact raw request body and timestamped HMAC-SHA256 signatures (`X-Signature: t=<unix seconds>,v1=<hex HMAC>`).
- Reject forged, malformed, stale, and unsupported events.
- Process successful payment events idempotently, verify the amount against the order total, and move unpaid orders to PLACED only after verification.
- Configure `PAYMENT_WEBHOOK_SECRET` separately from JWT secrets; add tests for signatures, timestamp rejection, duplicates, and amount mismatch.

**Done when:** only valid, idempotent payment success events can mark an order paid/accepted.

### Phase 8 — Grounded AI support

**Commit:** `Add order-grounded support endpoint`

**Validation commands:**

```cmd
npm.cmd install
npm.cmd run db:migrate
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

- Implement authenticated `POST /api/support/ask` for “where is my order?” and “why is it late?” queries.
- Retrieve only persisted order, fresh rider location, and ETA facts; enforce customer/admin access before any answer is generated.
- Provide deterministic grounded answers by default. If `SUPPORT_AI_API_KEY` is configured, use the optional OpenAI-compatible model with a strict JSON schema and factuality instruction.
- Return a delay classification and the underlying data sources; never invent status or ETA when facts are missing.
- Add tests for grounded status answers and cross-customer access denial.

**Done when:** answers cite current order facts and clearly handle unavailable or unknown information.

### Phase 9 — Evaluation, load simulation, and deployment docs

**Commit:** `Add dispatch simulator and deployment guide`

- Add integration coverage for dispatch races and the supplied evaluation hooks.
- Add a simulator for 200 orders and 100 moving riders, and verify the 100-rider/300-order dispatch scenario where practical.
- Review indexes, logging, configuration, rate limiting, and operational failure handling.
- Complete deployment, API, and walkthrough documentation.

**Done when:** automated tests, simulator instructions, and deployment documentation are reproducible.

## Local development

Requirements: Node.js 20+ and Docker Compose.

```sh
npm install
cp .env.example .env
docker compose up -d
npm run dev
```

The API listens on `http://localhost:3000` by default. Check `GET /health` for service health. The Compose services expose PostgreSQL/PostGIS on port `5432` and Redis on port `6379`. Run migrations after starting Postgres with `npm.cmd run db:migrate`.

Useful commands:

```sh
npm test
npm run typecheck
npm run build
npm start
```

- The `.env.example` file documents local defaults. Set `JWT_SECRET` to a random secret of at least 32 characters outside local development. Keep real credentials and secrets in the untracked `.env` file. Phase 1 starts the dependency services; database migrations and application-level dependency health checks are added in a later phase.

### Phase 2 validation

```cmd
npm.cmd install
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

Open `http://localhost:3000/docs` for the API reference. The evaluation fixture endpoint is disabled unless `EVAL_ACTORS_ENABLED=true` is set in `.env`.

### Phase 1 validation

```cmd
npm.cmd install
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

The health endpoint can be checked after starting the service:

```cmd
curl.exe http://localhost:3000/health
```

Expected response: `{"status":"ok"}`.
