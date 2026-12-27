# Tomato Live Architecture

## Overview

Tomato Live is a backend-only order dispatch and tracking service for a single-city delivery area. Express exposes the HTTP API; PostgreSQL/PostGIS owns durable business and geographic state; Redis supports BullMQ jobs and shared rate limits. Socket.IO and server-sent events deliver tracking updates.

```mermaid
flowchart LR
    Client[Customer, restaurant, rider clients] --> API[Express API]
    API --> Auth[JWT authentication and roles]
    API --> DB[(PostgreSQL and PostGIS)]
    API --> Redis[(Redis)]
    Redis --> Worker[BullMQ dispatch worker]
    Worker --> DB
    API --> Realtime[Socket.IO and SSE]
    Realtime --> Client
```

## Local setup

Requirements: Node.js 20+ and Docker Compose.

```powershell
npm.cmd install
Copy-Item .env.example .env
# Edit .env only if your local ports or secrets differ from the example.
docker compose up -d
npm.cmd run db:migrate
npm.cmd run dev
```

The API defaults to `http://localhost:3000`. Compose maps PostgreSQL to `localhost:5433` and Redis to `localhost:6379`. Health is available at `GET /health`; interactive API docs are at `/docs`.

To stop the services while preserving local database data:

```powershell
docker compose down
```

Use `docker compose down -v` only when you intentionally want to delete local database and Redis volumes.

## Environment configuration

`.env.example` provides local development values. The database URL must use the host-mapped port (`5433` with the supplied Compose file). The app also accepts defaults for local use, but production deployments should provide explicit values.

| Variable | Purpose | Local behavior / production guidance |
| --- | --- | --- |
| `NODE_ENV` | Runtime environment | `development` by default; set `production` in deployment |
| `PORT` | HTTP listen port | `3000` by default |
| `LOG_LEVEL` | Structured log verbosity | `info` by default |
| `DATABASE_URL` | PostgreSQL/PostGIS connection | Local example uses `localhost:5433`; set a private managed database URL in production |
| `REDIS_URL` | Redis connection for BullMQ and rate limits | Local example uses `localhost:6379`; set a private Redis service URL in production |
| `DISPATCH_RADIUS_METERS` | Maximum distance for rider offers | `5000` by default |
| `DISPATCH_OFFER_TIMEOUT_SECONDS` | Time before a rider offer expires | `30` by default |
| `RIDER_CAPACITY_DEFAULT` | Default active-order capacity | `1` by default |
| `JWT_SECRET` | Signs and verifies bearer tokens | Local-only fallback; use a unique, generated secret of at least 32 characters in production |
| `PAYMENT_WEBHOOK_SECRET` | Verifies payment webhook HMAC signatures | Local-only fallback; use a unique secret of at least 32 characters in production |
| `EVAL_ACTORS_ENABLED` | Enables `POST /api/eval/actors` | `false` by default; enable only in isolated evaluation environments |
| `RATE_LIMIT_WINDOW_MS` | Shared rate-limit window | `60000` ms by default |
| `RATE_LIMIT_MAX` | General API requests per identity/window | `120` by default; login/register have a separate limit of 10 per minute |
| `SUPPORT_AI_API_KEY` | Optional OpenAI-compatible support provider key | Unset by default; enabling it shares order facts with that provider and can incur cost |
| `SUPPORT_AI_MODEL` | Optional support model name | `gpt-4o-mini` by default |

Never commit `.env`, production credentials, or tokens. Rotate any secret that has been exposed. Redis rate limiting fails open if Redis is unavailable; monitor service health and logs.

## System responsibilities and data model

### PostgreSQL/PostGIS — source of truth

The SQL migrations under `src/db/migrations` define durable state:

- `users`: registered customer, restaurant, rider, and admin accounts with scrypt password hashes.
- `orders`: customer, restaurant, lifecycle status, amount, items, cancellation reason, rider assignment, optional surge multiplier, and optional route membership.
- `order_idempotency_keys`: unique `(customer_id, idempotency_key)` records and request hashes to replay safely or reject changed payloads.
- `order_payments` and webhook event records: payment status and replay protection.
- `rider_locations`: latest rider coordinates as PostGIS `geography(Point, 4326)`, ping freshness, and capacity.
- `restaurant_locations`: restaurant coordinates used for distance calculations and surge-zone lookup.
- `rider_offers` and `dispatch_attempts`: offer expiry/status and which riders have been tried for an order.
- `order_tracking_events`: durable status/location events used by tracking clients.
- `dispatch_surge_zones`: enabled geographic zones, radius, multiplier, and active interval.
- `delivery_routes`: route identity and rider for a two-order batch; orders refer to the route through `route_id`.

PostGIS geography and GIST indexes support radius and distance queries in meters. Redis is not authoritative for these business records.

### Redis and BullMQ

BullMQ queues dispatch after an order becomes READY, schedules offer expiry, and retries queue work. The worker calls the repository layer, which checks durable order/rider state inside PostgreSQL transactions. Redis also stores shared rate-limit counters. A Redis outage can pause dispatch and causes rate limiting to fail open; it does not replace database state.

### HTTP and realtime flows

1. Customers authenticate and create orders with an `Idempotency-Key`.
2. Payment webhook events are verified with timestamped HMAC signatures; successful payment is required before initial placement.
3. Restaurants advance eligible orders to READY, which queues rider dispatch.
4. Dispatch selects the nearest fresh eligible rider using PostGIS, creates a timed offer, and queues its expiry.
5. Rider acceptance is checked transactionally against order status, rider freshness, and capacity.
6. Authorized customers, restaurants, and assigned riders receive tracking snapshots and updates through SSE or Socket.IO.
7. Support answers use authorized persisted order facts; the optional AI provider is not required for deterministic fallback responses.

## Trade-offs and known boundaries

- **PostGIS over Redis GEO for locations:** PostgreSQL is already the durable business store, allowing rider freshness, capacity, and spatial eligibility to be checked together with transactional dispatch. This avoids split-brain location state; Redis remains useful for transient jobs and counters.
- **Redis/BullMQ for asynchronous work:** dispatch and offer timers should not hold HTTP requests open. Database constraints and transactions still protect assignment correctness if jobs retry.
- **SSE plus Socket.IO:** SSE offers a simple one-way tracking stream, while Socket.IO supports bidirectional subscriptions. Both require authorization against the order.
- **PostgreSQL-backed auth accounts:** registered accounts are persisted in the `users` table (`000_users.sql`) with scrypt password hashing; production deployments should still add explicit admin provisioning flows.
- **Restaurant provisioning:** restaurant profile/location management is not implemented; `restaurant_locations` must be populated by seed/admin tooling.
- **Batching is integrated but limited:** normal dispatch looks for a pair of eligible nearby READY orders before offering an individual order; acceptance assigns both orders together subject to rider capacity. Route sequencing, lifecycle behavior, and customer-facing batching policy still need follow-up before production use.
- **Rate limiter failure mode:** rate limiting is shared in Redis and fails open on Redis errors to preserve API availability. Deployments that require fail-closed behavior should make that explicit and test the operational impact.
- **Evaluation endpoint:** actor generation returns deterministic IDs; protect it with `EVAL_ACTORS_ENABLED=true` only in an isolated test environment. Do not enable it publicly.
- **Support AI privacy/cost:** when configured, live order facts are sent to the specified external OpenAI-compatible endpoint. Review data-sharing terms and expected cost before enabling.
- **Frontend:** deferred; this repository contains backend services and API docs only.
