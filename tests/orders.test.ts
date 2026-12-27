import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';

const customer = { email: 'order-customer@example.com', password: 'safe-password-123', role: 'customer' };
const restaurant = { email: 'order-restaurant@example.com', password: 'safe-password-123', role: 'restaurant' };

async function authFor(user: typeof customer | typeof restaurant): Promise<{ token: string; userId: string }> {
  const res = await request(app).post('/api/auth/register').send(user);
  if (res.status === 201) return { token: res.body.token, userId: res.body.user.id };
  const login = await request(app).post('/api/auth/login').send({ email: user.email, password: user.password });
  return { token: login.body.token, userId: login.body.user.id };
}

async function tokenFor(user: typeof customer | typeof restaurant): Promise<string> {
  return (await authFor(user)).token;
}

beforeAll(async () => {
  await pool.query(`CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY, customer_id text NOT NULL, restaurant_id text NOT NULL, status text NOT NULL,
    total numeric(12, 2) NOT NULL, currency char(3) NOT NULL DEFAULT 'USD', items jsonb NOT NULL,
    cancellation_reason text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    surge_multiplier numeric(6,3) NOT NULL DEFAULT 1.0
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS order_idempotency_keys (
    customer_id text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL,
    order_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (customer_id, idempotency_key)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS order_payments (
    id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    provider_event_id text UNIQUE, status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS assigned_rider_id text');
  await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS surge_multiplier numeric(6,3) NOT NULL DEFAULT 1.0');
  await pool.query(`CREATE TABLE IF NOT EXISTS restaurant_locations (
    restaurant_id text PRIMARY KEY, location geography(Point,4326) NOT NULL, latitude double precision NOT NULL,
    longitude double precision NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS dispatch_surge_zones (
    id bigserial PRIMARY KEY, zone_name text NOT NULL, center geography(Point,4326) NOT NULL,
    radius_meters integer NOT NULL, multiplier numeric(6,3) NOT NULL, starts_at timestamptz NOT NULL DEFAULT now(),
    ends_at timestamptz, enabled boolean NOT NULL DEFAULT true
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS order_tracking_events (
    id bigserial PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    event_type text NOT NULL, status text, latitude double precision, longitude double precision,
    eta_minutes integer, created_at timestamptz NOT NULL DEFAULT now()
  )`);
});

beforeEach(async () => {
  await pool.query('TRUNCATE order_idempotency_keys, order_payments, orders, dispatch_surge_zones, restaurant_locations CASCADE');
});

afterAll(async () => {
  await pool.end();
});

describe('order lifecycle', () => {
  it('creates once and replays the same idempotency key', async () => {
    const customerToken = await tokenFor(customer);
    const payload = { restaurant_id: 'restaurant-1', items: [{ name: 'Tomato soup', quantity: 2, unit_price: 4.5 }] };
    const first = await request(app).post('/api/orders').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'same-key').send(payload);
    expect(first.status).toBe(201);
    expect(first.body.order).toMatchObject({ status: 'PENDING_PAYMENT', total: 9, id: expect.any(String) });

    const replay = await request(app).post('/api/orders').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'same-key').send(payload);
    expect(replay.status).toBe(200);
    expect(replay.body.order.id).toBe(first.body.order.id);

    const conflict = await request(app).post('/api/orders').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', 'same-key').send({ ...payload, items: [{ name: 'Other', quantity: 1, unit_price: 8 }] });
    expect(conflict.status).toBe(409);
    const count = await pool.query('SELECT count(*) FROM orders');
    expect(Number(count.rows[0].count)).toBe(1);
  });

  it('applies the highest active surge multiplier for the restaurant location', async () => {
    const customerToken = await tokenFor(customer);
    await pool.query(`INSERT INTO restaurant_locations (restaurant_id, location, latitude, longitude)
      VALUES ('surge-restaurant', ST_SetSRID(ST_MakePoint(-74.006,40.7128),4326)::geography,40.7128,-74.006)`);
    await pool.query(`INSERT INTO dispatch_surge_zones (zone_name, center, radius_meters, multiplier)
      VALUES ('busy', ST_SetSRID(ST_MakePoint(-74.006,40.7128),4326)::geography,1000,1.5),
             ('peak', ST_SetSRID(ST_MakePoint(-74.006,40.7128),4326)::geography,500,2.0)`);
    const created = await request(app).post('/api/orders').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', randomUUID())
      .send({ restaurant_id: 'surge-restaurant', items: [{ name: 'Soup', quantity: 2, unit_price: 5 }] });
    expect(created.status).toBe(201);
    expect(created.body.order).toMatchObject({ total: 20, surge_multiplier: 2 });
  });

  it('rejects illegal transition and requires payment before initial placement', async () => {
    const customerToken = await tokenFor(customer);
    const { token: restaurantToken, userId: restaurantId } = await authFor(restaurant);
    const create = await request(app).post('/api/orders').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', randomUUID()).send({ restaurant_id: restaurantId, items: [{ name: 'Soup', quantity: 1, unit_price: 5 }] });
    const id = create.body.order.id;

    const unpaidAccept = await request(app).post(`/api/orders/${id}/status`).set('Authorization', `Bearer ${restaurantToken}`).send({ status: 'ACCEPTED' });
    expect(unpaidAccept.status).toBe(409);
    expect(unpaidAccept.body.error.code).toBe('PAYMENT_REQUIRED');

    const invalidReady = await request(app).post(`/api/orders/${id}/status`).set('Authorization', `Bearer ${restaurantToken}`).send({ status: 'READY' });
    expect(invalidReady.status).toBe(409);
    expect(invalidReady.body.error.code).toBe('INVALID_ORDER_TRANSITION');
  });

  it('rejects access to another user’s order', async () => {
    const customerToken = await tokenFor(customer);
    const otherToken = await tokenFor({ ...customer, email: 'other@example.com' });
    const created = await request(app).post('/api/orders').set('Authorization', `Bearer ${customerToken}`).set('Idempotency-Key', randomUUID()).send({ restaurant_id: 'restaurant-1', items: [{ name: 'Soup', quantity: 1, unit_price: 5 }] });
    const response = await request(app).get(`/api/orders/${created.body.order.id}`).set('Authorization', `Bearer ${otherToken}`);
    expect(response.status).toBe(403);
  });
});
