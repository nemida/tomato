import { randomUUID } from 'node:crypto';
import { acceptOffer, batchReadyOrders, expireOffer, findBatchForReadyOrder, listRiderOffers, offerNextRider } from '../src/dispatch/repository';
import { pool } from '../src/db/pool';

const restaurantId = 'dispatch-restaurant';
const riderId = 'dispatch-rider';

beforeAll(async () => {
  await pool.query('CREATE EXTENSION IF NOT EXISTS postgis');
  await pool.query(`CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY, customer_id text NOT NULL, restaurant_id text NOT NULL, status text NOT NULL,
    total numeric(12,2) NOT NULL, currency char(3) NOT NULL DEFAULT 'USD', items jsonb NOT NULL,
    cancellation_reason text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    assigned_rider_id text, route_id uuid
  )`);
  await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS route_id uuid');
  await pool.query(`CREATE TABLE IF NOT EXISTS delivery_routes (
    id uuid PRIMARY KEY, rider_id text NOT NULL, status text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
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
  await pool.query('TRUNCATE dispatch_attempts, rider_offers, delivery_routes, rider_locations, restaurant_locations, orders CASCADE');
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

  it('batches two nearby ready orders automatically from the dispatch candidate path', async () => {
    await pool.query('UPDATE rider_locations SET capacity = 2 WHERE rider_id = $1', [riderId]);
    await pool.query(`INSERT INTO restaurant_locations (restaurant_id, location, latitude, longitude)
      VALUES ('dispatch-restaurant-auto', ST_SetSRID(ST_MakePoint(-74.001,40.713),4326)::geography,40.713,-74.001)`);
    const first = await createReadyOrder();
    const second = randomUUID();
    await pool.query(`INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
      VALUES ($1, 'customer', 'dispatch-restaurant-auto', 'READY', 10, '[]'::jsonb)`, [second]);
    const batch = await findBatchForReadyOrder(first);
    expect(batch?.orderIds).toContain(first);
    expect(batch?.orderIds).toContain(second);
    const routes = await pool.query('SELECT count(DISTINCT route_id) FROM orders WHERE id = ANY($1::uuid[])', [[first, second]]);
    expect(Number(routes.rows[0].count)).toBe(1);
    const beforeAccept = await pool.query('SELECT count(*) FROM orders WHERE id = ANY($1::uuid[]) AND assigned_rider_id IS NOT NULL', [[first, second]]);
    expect(Number(beforeAccept.rows[0].count)).toBe(0);
    const accepted = await acceptOffer(batch!.offerId!, batch!.riderId);
    expect(accepted).toBe('accepted');
    const afterAccept = await pool.query('SELECT count(*) FROM orders WHERE id = ANY($1::uuid[]) AND assigned_rider_id = $2', [[first, second], riderId]);
    expect(Number(afterAccept.rows[0].count)).toBe(2);
  });

  it('batches two nearby ready orders into one rider route within capacity', async () => {
    await pool.query('UPDATE rider_locations SET capacity = 2 WHERE rider_id = $1', [riderId]);
    await pool.query(`INSERT INTO restaurant_locations (restaurant_id, location, latitude, longitude)
      VALUES ('dispatch-restaurant-2', ST_SetSRID(ST_MakePoint(-74.001,40.713),4326)::geography,40.713,-74.001)`);
    const first = await createReadyOrder();
    const second = randomUUID();
    await pool.query(`INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
      VALUES ($1, 'customer', 'dispatch-restaurant-2', 'READY', 10, '[]'::jsonb)`, [second]);
    const batch = await batchReadyOrders(riderId, [first, second]);
    expect(batch?.riderId).toBe(riderId);
    expect(batch?.orderIds).toHaveLength(2);
    expect(batch?.orderIds).toEqual(expect.arrayContaining([first, second]));
    const stored = await pool.query('SELECT route_id, assigned_rider_id FROM orders WHERE id = ANY($1::uuid[])', [[first, second]]);
    expect(stored.rows).toHaveLength(2);
    expect(stored.rows.every((row) => row.route_id === batch?.routeId)).toBe(true);
    expect(stored.rows.every((row) => row.assigned_rider_id === null)).toBe(true);
    expect(batch?.offerId).toEqual(expect.any(String));
    expect(await acceptOffer(batch!.offerId!, riderId)).toBe('accepted');
    const afterAccept = await pool.query('SELECT assigned_rider_id FROM orders WHERE id = ANY($1::uuid[])', [[first, second]]);
    expect(afterAccept.rows.every((row) => row.assigned_rider_id === riderId)).toBe(true);
  });

  it('rejects a batch beyond rider capacity and rejects distant orders', async () => {
    await pool.query(`INSERT INTO restaurant_locations (restaurant_id, location, latitude, longitude)
      VALUES ('dispatch-restaurant-2', ST_SetSRID(ST_MakePoint(-74.001,40.713),4326)::geography,40.713,-74.001)`);
    const first = await createReadyOrder();
    const second = randomUUID();
    await pool.query(`INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
      VALUES ($1, 'customer', 'dispatch-restaurant-2', 'READY', 10, '[]'::jsonb)`, [second]);
    expect(await batchReadyOrders(riderId, [first, second])).toBeUndefined();
    await pool.query('UPDATE rider_locations SET capacity = 2 WHERE rider_id = $1', [riderId]);
    await pool.query(`INSERT INTO restaurant_locations (restaurant_id, location, latitude, longitude)
      VALUES ('far-restaurant', ST_SetSRID(ST_MakePoint(-73.9,40.8),4326)::geography,40.8,-73.9)`);
    const far = randomUUID();
    await pool.query(`INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
      VALUES ($1, 'customer', 'far-restaurant', 'READY', 10, '[]'::jsonb)`, [far]);
    expect(await batchReadyOrders(riderId, [first, far])).toBeUndefined();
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
