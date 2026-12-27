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

export interface OrderBatch {
  routeId: string;
  riderId: string;
  orderIds: string[];
  offerId?: string;
  offeredAt?: string;
  expiresAt?: string;
}

export async function offerNextRider(orderId: string): Promise<Offer | undefined> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await client.query<{ status: string; restaurant_id: string; assigned_rider_id: string | null; route_id: string | null }>(
      'SELECT status, restaurant_id, assigned_rider_id, route_id FROM orders WHERE id = $1 FOR UPDATE', [orderId]
    );
    if (!order.rowCount || order.rows[0].status !== 'READY' || order.rows[0].assigned_rider_id || order.rows[0].route_id) {
      await client.query('COMMIT');
      return undefined;
    }
    const existingOffer = await client.query(
      "SELECT 1 FROM rider_offers WHERE order_id=$1 AND status='PENDING' AND expires_at>now()", [orderId]
    );
    if (existingOffer.rowCount) {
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
         AND NOT EXISTS (
           SELECT 1 FROM rider_offers ro
           WHERE ro.rider_id = rl.rider_id AND ro.status = 'PENDING' AND ro.expires_at > now()
         )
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
    const route = await client.query<{ id: string }>(
      'SELECT route_id AS id FROM orders WHERE id = $1 AND route_id IS NOT NULL', [orderId]
    );
    if (route.rowCount) {
      const routeOrderIds = await client.query<{ id: string }>('SELECT id FROM orders WHERE route_id = $1', [route.rows[0].id]);
      await client.query('UPDATE orders SET route_id = NULL WHERE route_id = $1', [route.rows[0].id]);
      await client.query("UPDATE delivery_routes SET status='CANCELLED', updated_at=now() WHERE id=$1", [route.rows[0].id]);
      await client.query("UPDATE rider_offers SET status='SUPERSEDED', responded_at=now() WHERE order_id = ANY($1::uuid[]) AND status='PENDING' AND id <> $2", [routeOrderIds.rows.map((row) => row.id), offerId]);
      await client.query('DELETE FROM dispatch_attempts WHERE order_id = ANY($1::uuid[])', [routeOrderIds.rows.map((row) => row.id)]);
    }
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
    const orderResult = await client.query<{ status: string; assigned_rider_id: string | null; route_id: string | null }>(
      'SELECT status, assigned_rider_id, route_id FROM orders WHERE id = $1 FOR UPDATE', [offer.order_id]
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
    const batchOrders = orderResult.rows[0].route_id
      ? await client.query<{ id: string; status: string; assigned_rider_id: string | null }>(
        `SELECT id, status, assigned_rider_id FROM orders WHERE route_id = $1 ORDER BY id FOR UPDATE`, [orderResult.rows[0].route_id]
      )
      : { rows: [{ id: offer.order_id, status: orderResult.rows[0].status, assigned_rider_id: orderResult.rows[0].assigned_rider_id }] };
    if (batchOrders.rows.some((row) => row.status !== 'READY' || row.assigned_rider_id)) {
      await client.query('ROLLBACK'); return 'already_assigned';
    }
    if (Number(workload.rows[0].count) + batchOrders.rows.length > riderResult.rows[0].capacity) {
      await client.query('ROLLBACK'); return 'capacity';
    }
    await client.query('UPDATE orders SET assigned_rider_id = $2, updated_at = now() WHERE id = ANY($1::uuid[])', [batchOrders.rows.map((row) => row.id), riderId]);
    if (orderResult.rows[0].route_id) {
      await client.query("UPDATE delivery_routes SET status='ACTIVE', updated_at=now() WHERE id=$1", [orderResult.rows[0].route_id]);
    }
    await client.query("UPDATE rider_offers SET status = 'ACCEPTED', responded_at = now() WHERE id = $1", [offerId]);
    await client.query("UPDATE rider_offers SET status = 'SUPERSEDED', responded_at = now() WHERE order_id = ANY($1::uuid[]) AND id <> $2 AND status = 'PENDING'", [batchOrders.rows.map((row) => row.id), offerId]);
    await client.query('DELETE FROM dispatch_attempts WHERE order_id = ANY($1::uuid[])', [batchOrders.rows.map((row) => row.id)]);
    await client.query('COMMIT');
    return 'accepted';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function findBatchForReadyOrder(orderId: string): Promise<OrderBatch | undefined> {
  const order = await pool.query<{ restaurant_id: string; latitude: number; longitude: number }>(
    `SELECT o.restaurant_id, rl.latitude, rl.longitude FROM orders o
     JOIN restaurant_locations rl ON rl.restaurant_id = o.restaurant_id
     WHERE o.id = $1 AND o.status = 'READY' AND o.assigned_rider_id IS NULL AND o.route_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM rider_offers active WHERE active.order_id = o.id AND active.status = 'PENDING' AND active.expires_at > now())`, [orderId]
  );
  if (!order.rowCount) return undefined;
  const candidates = await pool.query<{ id: string }>(
    `SELECT other.id FROM orders other
     JOIN restaurant_locations other_location ON other_location.restaurant_id = other.restaurant_id
     WHERE other.status = 'READY' AND other.assigned_rider_id IS NULL AND other.route_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM rider_offers active WHERE active.order_id = other.id AND active.status = 'PENDING' AND active.expires_at > now())
       AND other.id <> $1 AND other.restaurant_id <> $2
       AND ST_DWithin(other_location.location, ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography, 1500)
     ORDER BY other.created_at, other.id LIMIT 20`,
    [orderId, order.rows[0].restaurant_id, order.rows[0].latitude, order.rows[0].longitude]
  );
  for (const candidate of candidates.rows) {
    const batch = await batchReadyOrdersForOrders([orderId, candidate.id]);
    if (batch) return batch;
  }
  return undefined;
}

export async function batchReadyOrders(riderId: string, orderIds: string[]): Promise<OrderBatch | undefined> {
  if (orderIds.length !== 2 || orderIds[0] === orderIds[1]) return undefined;
  return batchReadyOrdersForOrders(orderIds, riderId);
}

async function batchReadyOrdersForOrders(orderIds: string[], preferredRiderId?: string): Promise<OrderBatch | undefined> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['dispatch-batch-candidate']);
    const orders = await client.query<{ id: string; restaurant_id: string; status: string; assigned_rider_id: string | null; route_id: string | null }>(
      `SELECT id, restaurant_id, status, assigned_rider_id, route_id FROM orders
       WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [orderIds]
    );
    if (orders.rowCount !== 2 || orders.rows.some((row) => row.status !== 'READY' || row.assigned_rider_id || row.route_id)) {
      await client.query('ROLLBACK');
      return undefined;
    }
    const restaurantIds = orders.rows.map((row) => row.restaurant_id);
    if (new Set(restaurantIds).size !== 2) {
      await client.query('ROLLBACK');
      return undefined;
    }
    const restaurants = await client.query<{ restaurant_id: string; latitude: number; longitude: number }>(
      'SELECT restaurant_id, latitude, longitude FROM restaurant_locations WHERE restaurant_id = ANY($1::text[])', [restaurantIds]
    );
    if (restaurants.rowCount !== 2) {
      await client.query('ROLLBACK');
      return undefined;
    }
    const positions = restaurants.rows;
    const closeEnough = await client.query<{ close_enough: boolean }>(
      `SELECT ST_DWithin(ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
                         ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, 1500) AS close_enough`,
      [positions[0].longitude, positions[0].latitude, positions[1].longitude, positions[1].latitude]
    );
    if (!closeEnough.rows[0].close_enough) {
      await client.query('ROLLBACK');
      return undefined;
    }
    const riders = await client.query<{ rider_id: string; capacity: number }>(
      `SELECT rl.rider_id, rl.capacity FROM rider_locations rl
       WHERE rl.last_ping_at >= now() - interval '60 seconds'
         AND ($1::text IS NULL OR rl.rider_id = $1)
         AND ST_DWithin(rl.location, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, $4)
         AND NOT EXISTS (SELECT 1 FROM rider_offers ro WHERE ro.rider_id=rl.rider_id AND ro.status='PENDING' AND ro.expires_at>now())
       ORDER BY ST_Distance(rl.location, ST_SetSRID(ST_MakePoint($3, $2),4326)::geography), rl.rider_id
       FOR UPDATE OF rl SKIP LOCKED`,
      [preferredRiderId ?? null, positions[0].latitude, positions[0].longitude, env.DISPATCH_RADIUS_METERS]
    );
    let riderId: string | undefined;
    for (const candidate of riders.rows) {
      await client.query('SAVEPOINT rider_capacity_check');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rider-capacity:${candidate.rider_id}`]);
      const workload = await client.query<{ count: string }>(
        "SELECT count(*) FROM orders WHERE assigned_rider_id=$1 AND status IN ('ACCEPTED','READY','PICKED_UP')", [candidate.rider_id]
      );
      const activeOffers = await client.query<{ count: string }>(
        "SELECT count(*) FROM rider_offers WHERE rider_id=$1 AND status='PENDING' AND expires_at>now()", [candidate.rider_id]
      );
      if (Number(workload.rows[0].count) + Number(activeOffers.rows[0].count) + 2 <= candidate.capacity) {
        riderId = candidate.rider_id;
        await client.query('RELEASE SAVEPOINT rider_capacity_check');
        break;
      }
      await client.query('ROLLBACK TO SAVEPOINT rider_capacity_check');
      await client.query('RELEASE SAVEPOINT rider_capacity_check');
    }
    if (!riderId) {
      await client.query('ROLLBACK');
      return undefined;
    }
    const routeId = randomUUID();
    const offer = await client.query<{ id: string; offered_at: Date; expires_at: Date }>(
      `INSERT INTO rider_offers (id, order_id, rider_id, status, expires_at)
       VALUES ($1,$2,$3,'PENDING',now()+($4 * interval '1 second')) RETURNING id,offered_at,expires_at`,
      [randomUUID(), orders.rows[0].id, riderId, env.DISPATCH_OFFER_TIMEOUT_SECONDS]
    );
    await client.query("INSERT INTO delivery_routes (id,rider_id,status) VALUES ($1,$2,'ACTIVE')", [routeId, riderId]);
    await client.query('UPDATE orders SET route_id=$2, updated_at=now() WHERE id=ANY($1::uuid[])', [orders.rows.map((row) => row.id), routeId]);
    await client.query('COMMIT');
    return {
      routeId, riderId, orderIds: orders.rows.map((row) => row.id), offerId: offer.rows[0].id,
      offeredAt: offer.rows[0].offered_at.toISOString(), expiresAt: offer.rows[0].expires_at.toISOString()
    };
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
