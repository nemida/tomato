import { randomUUID } from 'node:crypto';
import { pool } from '../db/pool';
import { env } from '../config/env';

export interface Offer {
  offerId: string;
  orderId: string;
  riderId: string;
  offeredAt: string;
  expiresAt: string;
}

export async function offerNextRider(orderId: string): Promise<Offer | undefined> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await client.query<{ status: string; restaurant_id: string }>(
      'SELECT status, restaurant_id FROM orders WHERE id = $1 FOR UPDATE', [orderId]
    );
    if (!order.rowCount || order.rows[0].status !== 'READY') {
      await client.query('COMMIT');
      return undefined;
    }
    const restaurant = await client.query<{ latitude: number; longitude: number }>(
      'SELECT latitude, longitude FROM restaurant_locations WHERE restaurant_id = $1', [order.rows[0].restaurant_id]
    );
    if (!restaurant.rowCount) {
      await client.query('COMMIT');
      return undefined;
    }
    await client.query('INSERT INTO dispatch_attempts (order_id) VALUES ($1) ON CONFLICT (order_id) DO NOTHING', [orderId]);
    const candidate = await client.query<{ rider_id: string }>(
      `SELECT rl.rider_id FROM rider_locations rl
       WHERE rl.last_ping_at >= now() - interval '60 seconds'
         AND ST_DWithin(rl.location, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, $3)
         AND NOT EXISTS (SELECT 1 FROM dispatch_attempts da WHERE da.order_id = $4 AND rl.rider_id = ANY(da.attempted_riders))
         AND NOT EXISTS (SELECT 1 FROM rider_offers ro WHERE ro.rider_id = rl.rider_id AND ro.status = 'PENDING' AND ro.expires_at > now())
         AND (SELECT count(*) FROM orders assigned WHERE assigned.assigned_rider_id = rl.rider_id AND assigned.status IN ('ACCEPTED', 'READY', 'PICKED_UP')) < rl.capacity
       ORDER BY ST_Distance(rl.location, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography), rl.rider_id
       LIMIT 1 FOR UPDATE OF rl SKIP LOCKED`,
      [restaurant.rows[0].latitude, restaurant.rows[0].longitude, env.DISPATCH_RADIUS_METERS, orderId]
    );
    if (!candidate.rowCount) {
      await client.query('COMMIT');
      return undefined;
    }
    const offerId = randomUUID();
    const inserted = await client.query<{ offered_at: Date; expires_at: Date }>(
      `INSERT INTO rider_offers (id, order_id, rider_id, status, expires_at)
       VALUES ($1, $2, $3, 'PENDING', now() + ($4 * interval '1 second')) RETURNING offered_at, expires_at`,
      [offerId, orderId, candidate.rows[0].rider_id, env.DISPATCH_OFFER_TIMEOUT_SECONDS]
    );
    await client.query(
      'UPDATE dispatch_attempts SET attempted_riders = array_append(attempted_riders, $2), updated_at = now() WHERE order_id = $1',
      [orderId, candidate.rows[0].rider_id]
    );
    await client.query('COMMIT');
    return {
      offerId, orderId, riderId: candidate.rows[0].rider_id,
      offeredAt: inserted.rows[0].offered_at.toISOString(), expiresAt: inserted.rows[0].expires_at.toISOString()
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function expireOffer(offerId: string): Promise<string | undefined> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<{ order_id: string }>(
      `UPDATE rider_offers SET status = 'EXPIRED', responded_at = now()
       WHERE id = $1 AND status = 'PENDING' AND expires_at <= now() RETURNING order_id`, [offerId]
    );
    if (!result.rowCount) {
      await client.query('COMMIT');
      return undefined;
    }
    const orderId = result.rows[0].order_id;
    await client.query('DELETE FROM dispatch_attempts WHERE order_id = $1', [orderId]);
    await client.query('COMMIT');
    return orderId;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function acceptOffer(offerId: string, riderId: string): Promise<'accepted' | 'not_found' | 'expired' | 'already_assigned' | 'capacity'> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const offerResult = await client.query<{ order_id: string; rider_id: string; status: string; expires_at: Date }>(
      'SELECT order_id, rider_id, status, expires_at FROM rider_offers WHERE id = $1 FOR UPDATE', [offerId]
    );
    if (!offerResult.rowCount || offerResult.rows[0].rider_id !== riderId) {
      await client.query('ROLLBACK'); return 'not_found';
    }
    const offer = offerResult.rows[0];
    if (offer.status !== 'PENDING' || offer.expires_at <= new Date()) {
      await client.query('ROLLBACK'); return 'expired';
    }
    const orderResult = await client.query<{ status: string; assigned_rider_id: string | null }>(
      'SELECT status, assigned_rider_id FROM orders WHERE id = $1 FOR UPDATE', [offer.order_id]
    );
    if (!orderResult.rowCount || orderResult.rows[0].assigned_rider_id || orderResult.rows[0].status !== 'READY') {
      await client.query('ROLLBACK'); return 'already_assigned';
    }
    const riderResult = await client.query<{ capacity: number }>(
      "SELECT capacity FROM rider_locations WHERE rider_id = $1 AND last_ping_at >= now() - interval '60 seconds' FOR UPDATE", [riderId]
    );
    if (!riderResult.rowCount) {
      await client.query('ROLLBACK'); return 'capacity';
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rider-capacity:${riderId}`]);
    const workload = await client.query<{ count: string }>(
      "SELECT count(*) FROM orders WHERE assigned_rider_id = $1 AND status IN ('ACCEPTED', 'READY', 'PICKED_UP')", [riderId]
    );
    if (Number(workload.rows[0].count) >= riderResult.rows[0].capacity) {
      await client.query('ROLLBACK'); return 'capacity';
    }
    await client.query('UPDATE orders SET assigned_rider_id = $2, updated_at = now() WHERE id = $1', [offer.order_id, riderId]);
    await client.query("UPDATE rider_offers SET status = 'ACCEPTED', responded_at = now() WHERE id = $1", [offerId]);
    await client.query("UPDATE rider_offers SET status = 'SUPERSEDED', responded_at = now() WHERE order_id = $1 AND id <> $2 AND status = 'PENDING'", [offer.order_id, offerId]);
    await client.query('DELETE FROM dispatch_attempts WHERE order_id = $1', [offer.order_id]);
    await client.query('COMMIT');
    return 'accepted';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listRiderOffers(riderId: string): Promise<Offer[]> {
  const result = await pool.query<{ id: string; order_id: string; rider_id: string; offered_at: Date; expires_at: Date }>(
    `SELECT id, order_id, rider_id, offered_at, expires_at FROM rider_offers
     WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now() ORDER BY offered_at`, [riderId]
  );
  return result.rows.map((row) => ({
    offerId: row.id, orderId: row.order_id, riderId: row.rider_id,
    offeredAt: row.offered_at.toISOString(), expiresAt: row.expires_at.toISOString()
  }));
}
