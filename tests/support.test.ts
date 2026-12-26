import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';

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
  await pool.query(`CREATE TABLE IF NOT EXISTS restaurant_locations (
    restaurant_id text PRIMARY KEY, location geography(Point,4326) NOT NULL,
    latitude double precision NOT NULL, longitude double precision NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
  )`);
});

afterAll(async () => { await pool.end(); });

describe('grounded order support', () => {
  it('answers only from the customer’s persisted order status', async () => {
    const customer = await request(app).post('/api/auth/register').send({
      email: `support-customer-${randomUUID()}@example.com`, password: 'safe-password-123', role: 'customer'
    });
    const orderId = randomUUID();
    await pool.query(`INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
      VALUES ($1, $2, 'restaurant-1', 'READY', 14.5, '[]'::jsonb)`, [orderId, customer.body.user.id]);

    const response = await request(app).post('/api/support/ask')
      .set('Authorization', `Bearer ${customer.body.token}`)
      .send({ order_id: orderId, question: 'Where is my order?' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      order_id: orderId,
      delayReason: 'WAITING_FOR_RIDER',
      sources: ['order.status', 'order.assigned_rider_id']
    });
    expect(response.body.answer).toContain('READY');
  });

  it('does not reveal facts to another customer', async () => {
    const owner = await request(app).post('/api/auth/register').send({
      email: `support-owner-${randomUUID()}@example.com`, password: 'safe-password-123', role: 'customer'
    });
    const other = await request(app).post('/api/auth/register').send({
      email: `support-other-${randomUUID()}@example.com`, password: 'safe-password-123', role: 'customer'
    });
    const orderId = randomUUID();
    await pool.query(`INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
      VALUES ($1, $2, 'restaurant-1', 'DELIVERED', 9, '[]'::jsonb)`, [orderId, owner.body.user.id]);
    const response = await request(app).post('/api/support/ask')
      .set('Authorization', `Bearer ${other.body.token}`)
      .send({ order_id: orderId, question: 'Where is my order?' });
    expect(response.status).toBe(403);
  });
});
