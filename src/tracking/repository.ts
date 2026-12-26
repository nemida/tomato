import { pool } from '../db/pool';

export interface TrackingSnapshot {
  orderId: string;
  status: string;
  riderId: string | null;
  location: { lat: number; lng: number } | null;
  etaMinutes: number | null;
  updatedAt: string;
}

export async function getTrackingSnapshot(orderId: string): Promise<TrackingSnapshot | undefined> {
  const result = await pool.query<{
    order_id: string;
    status: string;
    assigned_rider_id: string | null;
    latitude: number | null;
    longitude: number | null;
    updated_at: Date;
  }>(
    `SELECT o.id AS order_id, o.status, o.assigned_rider_id,
       CASE WHEN rl.last_ping_at >= now() - interval '60 seconds' THEN rl.latitude END AS latitude,
       CASE WHEN rl.last_ping_at >= now() - interval '60 seconds' THEN rl.longitude END AS longitude,
       o.updated_at
     FROM orders o
     LEFT JOIN rider_locations rl ON rl.rider_id = o.assigned_rider_id
     WHERE o.id = $1`,
    [orderId]
  );
  if (!result.rowCount) return undefined;
  const row = result.rows[0];
  return {
    orderId: row.order_id,
    status: row.status,
    riderId: row.assigned_rider_id,
    location: row.latitude !== null && row.longitude !== null ? { lat: row.latitude, lng: row.longitude } : null,
    etaMinutes: null,
    updatedAt: row.updated_at.toISOString()
  };
}

export async function getOrderOwner(orderId: string): Promise<{ customerId: string; restaurantId: string; riderId: string | null } | undefined> {
  const result = await pool.query<{ customer_id: string; restaurant_id: string; assigned_rider_id: string | null }>(
    'SELECT customer_id, restaurant_id, assigned_rider_id FROM orders WHERE id = $1', [orderId]
  );
  return result.rowCount ? {
    customerId: result.rows[0].customer_id,
    restaurantId: result.rows[0].restaurant_id,
    riderId: result.rows[0].assigned_rider_id
  } : undefined;
}

export async function appendStatusEvent(orderId: string, status: string): Promise<void> {
  await pool.query("INSERT INTO order_tracking_events (order_id, event_type, status) VALUES ($1, 'STATUS', $2)", [orderId, status]);
}

export async function appendLocationEvent(orderId: string, latitude: number, longitude: number, etaMinutes: number | null): Promise<void> {
  await pool.query(
    `INSERT INTO order_tracking_events (order_id, event_type, latitude, longitude, eta_minutes)
     VALUES ($1, 'LOCATION', $2, $3, $4)`, [orderId, latitude, longitude, etaMinutes]
  );
}

export interface TrackingEventRow {
  id: string;
  event_type: string;
  status: string | null;
  latitude: number | null;
  longitude: number | null;
  eta_minutes: number | null;
  created_at: Date;
}

export async function getEventsAfter(orderId: string, afterId: number): Promise<TrackingEventRow[]> {
  const result = await pool.query<TrackingEventRow>(
    `SELECT id::text, event_type, status, latitude, longitude, eta_minutes, created_at
     FROM order_tracking_events WHERE order_id = $1 AND id > $2 ORDER BY id`, [orderId, afterId]
  );
  return result.rows;
}
