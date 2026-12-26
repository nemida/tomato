import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';

async function readTrackingSnapshot(token: string, orderId: string): Promise<{ status: number; contentType: string; body: string }> {
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const req = http.get(
        `http://127.0.0.1:${port}/api/orders/${orderId}/track`,
        { headers: { Authorization: `Bearer ${token}` } },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            body += chunk;
            if (!settled && body.includes('\n\n')) {
              settled = true;
              req.destroy();
              res.destroy();
              resolve({ status: res.statusCode ?? 0, contentType: res.headers['content-type'] ?? '', body });
            }
          });
          res.on('end', () => {
            if (!settled) {
              settled = true;
              resolve({ status: res.statusCode ?? 0, contentType: res.headers['content-type'] ?? '', body });
            }
          });
          res.on('error', (err) => { if (!settled) reject(err); });
        }
      );
      req.on('error', (err) => { if (!settled) reject(err); });
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

beforeAll(async () => {
  await pool.query(`CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY, customer_id text NOT NULL, restaurant_id text NOT NULL, status text NOT NULL,
    total numeric(12,2) NOT NULL, currency char(3) NOT NULL DEFAULT 'USD', items jsonb NOT NULL DEFAULT '[]'::jsonb,
    cancellation_reason text, assigned_rider_id text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS assigned_rider_id text');
  await pool.query(`CREATE TABLE IF NOT EXISTS rider_locations (
    rider_id text PRIMARY KEY, location geography(Point,4326) NOT NULL, latitude double precision NOT NULL,
    longitude double precision NOT NULL, capacity integer NOT NULL DEFAULT 1,
    last_ping_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS order_tracking_events (
    id bigserial PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    event_type text NOT NULL, status text, latitude double precision, longitude double precision,
    eta_minutes integer, created_at timestamptz NOT NULL DEFAULT now()
  )`);
});

afterAll(async () => { await pool.end(); });

describe('order tracking access and snapshots', () => {
  it('returns initial order snapshot to the owner and denies another actor', async () => {
    const owner = await request(app).post('/api/auth/register').send({
      email: `track-owner-${randomUUID()}@example.com`, password: 'safe-password-123', role: 'customer'
    });
    const stranger = await request(app).post('/api/auth/register').send({
      email: `track-stranger-${randomUUID()}@example.com`, password: 'safe-password-123', role: 'customer'
    });
    const id = randomUUID();
    await pool.query(
      `INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
       VALUES ($1, $2, 'restaurant-1', 'PLACED', 12.50, '[]'::jsonb)`, [id, owner.body.user.id]
    );

    const allowed = await readTrackingSnapshot(owner.body.token, id);
    expect(allowed.status).toBe(200);
    expect(allowed.contentType).toMatch(/text\/event-stream/);
    expect(allowed.body).toContain('event: snapshot');
    expect(allowed.body).toContain('PLACED');

    const denied = await request(app).get(`/api/orders/${id}/track`)
      .set('Authorization', `Bearer ${stranger.body.token}`);
    expect(denied.status).toBe(403);
  });
});
