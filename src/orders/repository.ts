import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from '../db/pool';
import { enqueueDispatch } from '../dispatch/queue';
import { isLegalTransition } from './state-machine';
import { appendStatusEvent } from '../tracking/repository';
import { trackingEvents } from '../tracking/events';

import type { Order, OrderItem } from './types';

interface OrderRow {
  id: string; customer_id: string; restaurant_id: string; status: Order['status']; total: string;
  currency: string; items: OrderItem[]; cancellation_reason: string | null; created_at: Date; updated_at: Date; surge_multiplier?: string;
}

function mapOrder(row: OrderRow): Order {
  return {
    id: row.id, customerId: row.customer_id, restaurantId: row.restaurant_id, status: row.status,
    total: Number(row.total), currency: row.currency, items: row.items,
    cancellationReason: row.cancellation_reason, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
    ...(row.surge_multiplier ? { surgeMultiplier: Number(row.surge_multiplier) } : {})
  };
}

export interface CreateOrderInput {
  customerId: string; restaurantId: string; items: OrderItem[]; currency: string; idempotencyKey: string; requestHash: string;
}
export type CreateOrderResult = { order: Order; replayed: boolean } | { conflict: true };

export async function createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${input.customerId}:${input.idempotencyKey}`]);
    const existingKey = await client.query<{ request_hash: string; order_id: string }>(
      'SELECT request_hash, order_id FROM order_idempotency_keys WHERE customer_id = $1 AND idempotency_key = $2',
      [input.customerId, input.idempotencyKey]
    );
    if (existingKey.rowCount) {
      if (existingKey.rows[0].request_hash !== input.requestHash) {
        await client.query('ROLLBACK');
        return { conflict: true };
      }
      const existing = await client.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [existingKey.rows[0].order_id]);
      await client.query('COMMIT');
      return { order: mapOrder(existing.rows[0]), replayed: true };
    }
    const id = randomUUID();
    const subtotal = input.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
    const restaurant = await client.query<{ latitude: number; longitude: number }>(
      'SELECT latitude, longitude FROM restaurant_locations WHERE restaurant_id = $1', [input.restaurantId]
    );
    const surgeMultiplier = restaurant.rowCount
      ? Number((await client.query<{ multiplier: string }>(
        `SELECT COALESCE(MAX(multiplier), 1)::text AS multiplier FROM dispatch_surge_zones
         WHERE enabled = true AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
           AND ST_DWithin(center, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, radius_meters)`,
        [restaurant.rows[0].latitude, restaurant.rows[0].longitude]
      )).rows[0].multiplier)
      : 1;
    const total = Math.round(subtotal * surgeMultiplier * 100) / 100;
    await client.query(
      `INSERT INTO orders (id, customer_id, restaurant_id, status, total, currency, items, surge_multiplier)
       VALUES ($1, $2, $3, 'PENDING_PAYMENT', $4, $5, $6, $7)`,
      [id, input.customerId, input.restaurantId, total.toFixed(2), input.currency, JSON.stringify(input.items), surgeMultiplier]
    );
    await client.query(
      `INSERT INTO order_idempotency_keys (customer_id, idempotency_key, request_hash, order_id)
       VALUES ($1, $2, $3, $4)`, [input.customerId, input.idempotencyKey, input.requestHash, id]
    );
    const created = await client.query<OrderRow & { surge_multiplier: string }>('SELECT * FROM orders WHERE id = $1', [id]);
    await client.query('COMMIT');
    return { order: mapOrder(created.rows[0]), replayed: false };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function getOrder(id: string, client?: PoolClient): Promise<Order | undefined> {
  const result = await (client ?? pool).query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
  return result.rowCount ? mapOrder(result.rows[0]) : undefined;
}

export async function transitionOrder(
  id: string, nextStatus: Order['status'], actorId: string, actorRole: string, reason?: string
): Promise<{ order?: Order; missing?: true; invalid?: true; paymentRequired?: true }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const selected = await client.query<OrderRow & { assigned_rider_id: string | null }>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
    if (!selected.rowCount) {
      await client.query('ROLLBACK');
      return { missing: true };
    }
    const current = mapOrder(selected.rows[0]);
    const authorized = actorRole === 'admin' ||
      (nextStatus === 'ACCEPTED' && actorRole === 'restaurant' && actorId === current.restaurantId) ||
      (nextStatus === 'READY' && actorRole === 'restaurant' && actorId === current.restaurantId) ||
      (nextStatus === 'CANCELLED' && ((actorRole === 'customer' && actorId === current.customerId) || (actorRole === 'restaurant' && actorId === current.restaurantId))) ||
      ((nextStatus === 'PICKED_UP' || nextStatus === 'DELIVERED') && actorRole === 'rider' && selected.rows[0].assigned_rider_id === actorId);
    if (!authorized) {
      await client.query('ROLLBACK');
      return { invalid: true };
    }
    if (current.status === 'PENDING_PAYMENT' && (nextStatus === 'PLACED' || nextStatus === 'ACCEPTED')) {
      const payment = await client.query("SELECT 1 FROM order_payments WHERE order_id = $1 AND status = 'SUCCEEDED'", [id]);
      if (!payment.rowCount) {
        await client.query('ROLLBACK');
        return { paymentRequired: true };
      }
    }
    if (!isLegalTransition(current.status, nextStatus)) {
      await client.query('ROLLBACK');
      return { invalid: true };
    }
    const updated = await client.query<OrderRow>(
      `UPDATE orders SET status = $2, cancellation_reason = $3, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, nextStatus, nextStatus === 'CANCELLED' ? (reason ?? null) : current.cancellationReason]
    );
    await client.query('COMMIT');
    await appendStatusEvent(id, nextStatus);
    trackingEvents.emit(id);
    trackingEvents.emit('tracking-update', id);
    if (nextStatus === 'READY') await enqueueDispatch(id);
    return { order: mapOrder(updated.rows[0]) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
