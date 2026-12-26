import { pool } from '../db/pool';

export interface RiderLocation {
  riderId: string;
  latitude: number;
  longitude: number;
  capacity: number;
  lastPingAt: string;
}

interface RiderLocationRow {
  rider_id: string;
  latitude: number;
  longitude: number;
  capacity: number;
  last_ping_at: Date;
}

function mapLocation(row: RiderLocationRow): RiderLocation {
  return {
    riderId: row.rider_id,
    latitude: row.latitude,
    longitude: row.longitude,
    capacity: row.capacity,
    lastPingAt: row.last_ping_at.toISOString()
  };
}

export async function saveLocation(
  riderId: string,
  latitude: number,
  longitude: number
): Promise<RiderLocation> {
  const result = await pool.query<RiderLocationRow>(
    `INSERT INTO rider_locations (rider_id, location, latitude, longitude, last_ping_at, updated_at)
     VALUES ($1, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, $2, $3, now(), now())
     ON CONFLICT (rider_id) DO UPDATE SET
       location = EXCLUDED.location,
       latitude = EXCLUDED.latitude,
       longitude = EXCLUDED.longitude,
       last_ping_at = now(),
       updated_at = now()
     RETURNING rider_id, latitude, longitude, capacity, last_ping_at`,
    [riderId, latitude, longitude]
  );
  return mapLocation(result.rows[0]);
}

export async function findAvailableRidersNear(
  latitude: number,
  longitude: number,
  radiusMeters: number,
  limit: number
): Promise<Array<RiderLocation & { distanceMeters: number }>> {
  const result = await pool.query<RiderLocationRow & { distance_meters: number }>(
    `SELECT rider_id, latitude, longitude, capacity, last_ping_at,
       ST_Distance(location, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography) AS distance_meters
     FROM rider_locations
     WHERE last_ping_at >= now() - interval '60 seconds'
       AND ST_DWithin(location, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, $3)
     ORDER BY ST_Distance(location, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography)
     LIMIT $4`,
    [latitude, longitude, radiusMeters, limit]
  );
  return result.rows.map((row) => ({ ...mapLocation(row), distanceMeters: Number(row.distance_meters) }));
}

export async function getRiderLocation(riderId: string): Promise<RiderLocation | undefined> {
  const result = await pool.query<RiderLocationRow>(
    'SELECT rider_id, latitude, longitude, capacity, last_ping_at FROM rider_locations WHERE rider_id = $1',
    [riderId]
  );
  return result.rowCount ? mapLocation(result.rows[0]) : undefined;
}
