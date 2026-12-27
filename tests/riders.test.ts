import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { app } from '../src/app';
import { pool } from '../src/db/pool';
import { clearUsersForTests } from '../src/auth/store';

const rider = { email: `location-rider-${randomUUID()}@example.com`, password: 'safe-password-123', role: 'rider' };
const otherRider = { email: `other-location-rider-${randomUUID()}@example.com`, password: 'safe-password-123', role: 'rider' };

async function register(user: typeof rider): Promise<{ id: string; token: string }> {
  const response = await request(app).post('/api/auth/register').send(user);
  return { id: response.body.user.id, token: response.body.token };
}

beforeAll(async () => {
  await pool.query(`CREATE TABLE IF NOT EXISTS rider_locations (
    rider_id text PRIMARY KEY,
    location geography(Point, 4326) NOT NULL,
    latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    capacity integer NOT NULL DEFAULT 1 CHECK (capacity > 0),
    last_ping_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS rider_locations_geography_idx ON rider_locations USING GIST (location)');
  await pool.query('CREATE INDEX IF NOT EXISTS rider_locations_last_ping_idx ON rider_locations (last_ping_at DESC)');
  await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS assigned_rider_id text');
  await pool.query(`CREATE TABLE IF NOT EXISTS order_tracking_events (
    id bigserial PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    event_type text NOT NULL, status text, latitude double precision, longitude double precision,
    eta_minutes integer, created_at timestamptz NOT NULL DEFAULT now()
  )`);
});

beforeEach(async () => {
  await clearUsersForTests();
  await pool.query('TRUNCATE rider_locations CASCADE');
});

afterAll(async () => {
  await pool.end();
});

describe('rider location ingestion', () => {
  it('upserts latest location for the authenticated rider', async () => {
    const actor = await register(rider);
    const first = await request(app)
      .post(`/api/riders/${actor.id}/location`)
      .set('Authorization', `Bearer ${actor.token}`)
      .send({ lat: 40.7128, lng: -74.006 });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ rider_id: actor.id, location: { lat: 40.7128, lng: -74.006 } });

    const second = await request(app)
      .post(`/api/riders/${actor.id}/location`)
      .set('Authorization', `Bearer ${actor.token}`)
      .send({ lat: 40.713, lng: -74.005 });
    expect(second.status).toBe(200);
    const rows = await pool.query('SELECT count(*) FROM rider_locations WHERE rider_id = $1', [actor.id]);
    expect(Number(rows.rows[0].count)).toBe(1);
    const saved = await pool.query('SELECT latitude, longitude FROM rider_locations WHERE rider_id = $1', [actor.id]);
    expect(saved.rows[0]).toMatchObject({ latitude: 40.713, longitude: -74.005 });
  });

  it('rejects invalid coordinates and updates by a different rider', async () => {
    const actor = await register(rider);
    const other = await register(otherRider);
    const invalid = await request(app)
      .post(`/api/riders/${actor.id}/location`)
      .set('Authorization', `Bearer ${actor.token}`)
      .send({ lat: 91, lng: 0 });
    expect(invalid.status).toBe(400);

    const forbidden = await request(app)
      .post(`/api/riders/${actor.id}/location`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({ lat: 40, lng: -73 });
    expect(forbidden.status).toBe(403);
  });

  it('returns only fresh riders from a radius query', async () => {
    const fresh = await register(rider);
    const stale = await register(otherRider);
    await request(app).post(`/api/riders/${fresh.id}/location`).set('Authorization', `Bearer ${fresh.token}`).send({ lat: 40.7128, lng: -74.006 });
    await request(app).post(`/api/riders/${stale.id}/location`).set('Authorization', `Bearer ${stale.token}`).send({ lat: 40.713, lng: -74.005 });
    await pool.query("UPDATE rider_locations SET last_ping_at = now() - interval '61 seconds' WHERE rider_id = $1", [stale.id]);

    const result = await pool.query<{ rider_id: string }>(
      `SELECT rider_id FROM rider_locations
       WHERE last_ping_at >= now() - interval '60 seconds'
         AND ST_DWithin(location, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, 5000)`,
      [40.7128, -74.006]
    );
    expect(result.rows.map((row) => row.rider_id)).toEqual([fresh.id]);
  });
});
