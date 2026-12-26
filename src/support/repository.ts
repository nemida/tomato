import { pool } from '../db/pool';

export interface SupportOrderFacts {
  id: string;
  status: string;
  total: number;
  currency: string;
  customerId: string;
  assignedRiderId: string | null;
  riderLocation: { lat: number; lng: number } | null;
  etaMinutes: number | null;
  createdAt: string;
  updatedAt: string;
}

export async function getSupportOrderFacts(orderId: string): Promise<SupportOrderFacts | undefined> {
  const result = await pool.query<{
    id: string;
    status: string;
    total: string;
    currency: string;
    customer_id: string;
    assigned_rider_id: string | null;
    latitude: number | null;
    longitude: number | null;
    created_at: Date;
    updated_at: Date;
    restaurant_latitude: number | null;
    restaurant_longitude: number | null;
  }>(
    `SELECT o.id, o.status, o.total, o.currency, o.customer_id, o.assigned_rider_id,
       CASE WHEN rider.last_ping_at >= now() - interval '60 seconds' THEN rider.latitude END AS latitude,
       CASE WHEN rider.last_ping_at >= now() - interval '60 seconds' THEN rider.longitude END AS longitude,
       o.created_at, o.updated_at, restaurant.latitude AS restaurant_latitude, restaurant.longitude AS restaurant_longitude
     FROM orders o
     LEFT JOIN rider_locations rider ON rider.rider_id = o.assigned_rider_id
     LEFT JOIN restaurant_locations restaurant ON restaurant.restaurant_id = o.restaurant_id
     WHERE o.id = $1`, [orderId]
  );
  if (!result.rowCount) return undefined;
  const row = result.rows[0];
  let etaMinutes: number | null = null;
  if (row.latitude !== null && row.longitude !== null && row.restaurant_latitude !== null && row.restaurant_longitude !== null) {
    const eta = await pool.query<{ minutes: number }>(
      `SELECT GREATEST(1, CEIL(ST_Distance(
         ST_SetSRID(ST_MakePoint($2, $1),4326)::geography,
         ST_SetSRID(ST_MakePoint($4, $3),4326)::geography
       ) / 250.0)::integer) AS minutes`,
      [row.latitude, row.longitude, row.restaurant_latitude, row.restaurant_longitude]
    );
    etaMinutes = eta.rows[0].minutes;
  }
  return {
    id: row.id,
    status: row.status,
    total: Number(row.total),
    currency: row.currency.trim(),
    customerId: row.customer_id,
    assignedRiderId: row.assigned_rider_id,
    riderLocation: row.latitude !== null && row.longitude !== null ? { lat: row.latitude, lng: row.longitude } : null,
    etaMinutes,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}
