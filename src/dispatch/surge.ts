import { pool } from '../db/pool';

export async function surgeMultiplierForPoint(latitude: number, longitude: number): Promise<number> {
  const result = await pool.query<{ multiplier: string }>(
    `SELECT COALESCE(MAX(multiplier), 1)::text AS multiplier
     FROM dispatch_surge_zones
     WHERE enabled = true
       AND starts_at <= now()
       AND (ends_at IS NULL OR ends_at > now())
       AND ST_DWithin(center, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, radius_meters)`,
    [latitude, longitude]
  );
  return Number(result.rows[0]?.multiplier ?? 1);
}
