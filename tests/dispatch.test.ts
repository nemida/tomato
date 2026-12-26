import { randomUUID } from 'node:crypto';
import { acceptOffer, expireOffer, listRiderOffers, offerNextRider } from '../src/dispatch/repository';
import { pool } from '../src/db/pool';

const restaurantId = 'dispatch-restaurant';
const riderId = 'dispatch-rider';

beforeAll(async () => {
  await pool.query('CREATE EXTENSION IF NOT EXISTS postgis');
  await pool.query(`CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY, customer_id text NOT NULL, restaurant_id text NOT NULL, status text NOT NULL,
    total numeric(12,2) NOT NULL, currency char(3) NOT NULL DEFAULT 'USD', items jsonb NOT NULL,
    cancellation_reason text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), assigned_rider_id text
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS rider_locations (
    rider_id text PRIMARY KEY, location geography(Point,4326) NOT NULL, latitude double precision NOT NULL,
    longitude double precision NOT NULL, capacity integer NOT NULL DEFAULT 1,
    last_ping_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS restaurant_locations (
    restaurant_id text PRIMARY KEY, location geography(Point,4326) NOT NULL,
    latitude double precision NOT NULL, longitude double precision NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS rider_offers (
    id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE, rider_id text NOT NULL,
    status text NOT NULL, offered_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, responded_at timestamptz,
    UNIQUE(order_id,rider_id)
  )`);
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS rider_offers_one_pending_per_order_idx ON rider_offers(order_id) WHERE status = \'PENDING\'');
  await pool.query(`CREATE TABLE IF NOT EXISTS dispatch_attempts (
    order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE, attempted_riders text[] NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now()
  )`);
});

beforeEach(async () => {
  await pool.query('TRUNCATE dispatch_attempts, rider_offers, rider_locations, restaurant_locations, orders CASCADE');
  await pool.query(`INSERT INTO restaurant_locations (restaurant_id, location, latitude, longitude)
    VALUES ($1, ST_SetSRID(ST_MakePoint(-74.006,40.7128),4326)::geography,40.7128,-74.006)`, [restaurantId]);
  await pool.query(`INSERT INTO rider_locations (rider_id, location, latitude, longitude, capacity)
    VALUES ($1, ST_SetSRID(ST_MakePoint(-74.006,40.7128),4326)::geography,40.7128,-74.006,1)`, [riderId]);
});

afterAll(async () => { await pool.end(); });

async function createReadyOrder(): Promise<string> {
  const id = randomUUID();
  await pool.query(`INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
    VALUES ($1, 'customer', $2, 'READY', 10, '[]'::jsonb)`, [id, restaurantId]);
  return id;
}

describe('queued dispatch persistence', () => {
  it('offers a ready order to the nearest fresh rider and lists it', async () => {
    const orderId = await createReadyOrder();
    const offer = await offerNextRider(orderId);
    expect(offer?.riderId).toBe(riderId);
    const offers = await listRiderOffers(riderId);
    expect(offers).toHaveLength(1);
    expect(offers[0].orderId).toBe(orderId);
  });

  it('accepts exactly once and rejects a second acceptance', async () => {
    const orderId = await createReadyOrder();
    const offer = await offerNextRider(orderId);
    expect(offer).toBeDefined();
    const results = await Promise.all([acceptOffer(offer!.offerId, riderId), acceptOffer(offer!.offerId, riderId)]);
    expect(results.filter((result) => result === 'accepted')).toHaveLength(1);
    const assigned = await pool.query('SELECT assigned_rider_id FROM orders WHERE id = $1', [orderId]);
    expect(assigned.rows[0].assigned_rider_id).toBe(riderId);
  });

  it('expires a timed-out offer', async () => {
    const orderId = await createReadyOrder();
    const offer = await offerNextRider(orderId);
    expect(offer).toBeDefined();
    await pool.query("UPDATE rider_offers SET expires_at = now() - interval '1 second' WHERE id = $1", [offer!.offerId]);
    expect(await expireOffer(offer!.offerId)).toBe(orderId);
    const status = await pool.query('SELECT status FROM rider_offers WHERE id = $1', [offer!.offerId]);
    expect(status.rows[0].status).toBe('EXPIRED');
  });
});
