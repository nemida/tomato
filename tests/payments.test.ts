import { createHmac } from 'node:crypto';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';

const secret = 'local-webhook-secret-change-this-32chars';

beforeAll(async () => {
  await pool.query(`CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY, customer_id text NOT NULL, restaurant_id text NOT NULL, status text NOT NULL,
    total numeric(12,2) NOT NULL, currency char(3) NOT NULL DEFAULT 'USD', items jsonb NOT NULL DEFAULT '[]'::jsonb,
    cancellation_reason text, assigned_rider_id text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS assigned_rider_id text');
  await pool.query(`CREATE TABLE IF NOT EXISTS order_payments (
    id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    provider_event_id text UNIQUE, status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS payment_webhook_events (
    provider_event_id text PRIMARY KEY, event_type text NOT NULL, order_id uuid NOT NULL REFERENCES orders(id),
    payload jsonb NOT NULL, received_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS order_tracking_events (
    id bigserial PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    event_type text NOT NULL, status text, latitude double precision, longitude double precision,
    eta_minutes integer, created_at timestamptz NOT NULL DEFAULT now()
  )`);
});

beforeEach(async () => {
  await pool.query('TRUNCATE payment_webhook_events, order_payments, order_tracking_events, orders CASCADE');
});

afterAll(async () => { await pool.end(); });

function signedRequest(body: object, timestamp = Math.floor(Date.now() / 1000), bodyOverride?: string) {
  const rawBody = bodyOverride ?? JSON.stringify(body);
  const signature = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  return request(app).post('/api/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('X-Signature', `t=${timestamp},v1=${signature}`)
    .send(rawBody);
}

describe('payment webhook', () => {
  it('verifies signature, marks payment and places the order idempotently', async () => {
    const orderId = 'a145d0c1-5cbf-42a4-8cc9-1a8c53e09570';
    await pool.query(`INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
      VALUES ($1, 'customer-1', 'restaurant-1', 'PENDING_PAYMENT', 12.5, '[]'::jsonb)`, [orderId]);
    const event = { id: 'evt-payment-1', type: 'payment.succeeded', data: { order_id: orderId, amount: 12.5 } };
    const first = await signedRequest(event);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ received: true, duplicate: false });
    const replay = await signedRequest(event);
    expect(replay.status).toBe(200);
    expect(replay.body.duplicate).toBe(true);
    const order = await pool.query('SELECT status FROM orders WHERE id = $1', [orderId]);
    expect(order.rows[0].status).toBe('PLACED');
    const payments = await pool.query('SELECT count(*) FROM order_payments WHERE order_id = $1', [orderId]);
    expect(Number(payments.rows[0].count)).toBe(1);
  });

  it('rejects stale timestamps, forged signatures and amount mismatches', async () => {
    const orderId = 'af0219b9-4556-45e1-a418-8e2e2fbdba10';
    await pool.query(`INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
      VALUES ($1, 'customer-1', 'restaurant-1', 'PENDING_PAYMENT', 12.5, '[]'::jsonb)`, [orderId]);
    const event = { id: 'evt-payment-2', type: 'payment.succeeded', data: { order_id: orderId, amount: 12.5 } };
    expect((await signedRequest(event, Math.floor(Date.now() / 1000) - 3600)).status).toBe(401);

    const forged = await request(app).post('/api/payments/webhook').set('Content-Type', 'application/json')
      .set('X-Signature', `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`).send(JSON.stringify(event));
    expect(forged.status).toBe(401);

    const mismatch = await signedRequest({ ...event, data: { ...event.data, amount: 99 } });
    expect(mismatch.status).toBe(409);
    const state = await pool.query('SELECT status FROM orders WHERE id = $1', [orderId]);
    expect(state.rows[0].status).toBe('PENDING_PAYMENT');
  });
});
