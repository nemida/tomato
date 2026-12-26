import { pool } from '../db/pool';

const ASSUMED_SPEED_METERS_PER_MINUTE = 250;

export async function calculateEtaMinutes(orderId: string): Promise<number | null> {
  const result = await pool.query<{ distance_meters: number }>(
    `SELECT ST_Distance(rider.location, restaurant.location) AS distance_meters
     FROM orders o
     JOIN rider_locations rider ON rider.rider_id = o.assigned_rider_id
       AND rider.last_ping_at >= now() - interval '60 seconds'
     JOIN restaurant_locations restaurant ON restaurant.restaurant_id = o.restaurant_id
     WHERE o.id = $1 AND o.status IN ('ACCEPTED', 'READY', 'PICKED_UP')`,
    [orderId]
  );
  if (!result.rowCount) return null;
  return Math.max(1, Math.ceil(Number(result.rows[0].distance_meters) / ASSUMED_SPEED_METERS_PER_MINUTE));
}
