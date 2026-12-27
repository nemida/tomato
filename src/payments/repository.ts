import { randomUUID } from 'node:crypto';
import { pool } from '../db/pool';

export interface PaymentEvent {
  id: string;
  type: string;
  data: { order_id: string; amount: number };
}

export type ProcessPaymentResult = 'processed' | 'duplicate' | 'order_not_found' | 'amount_mismatch';

export async function processPaymentEvent(event: PaymentEvent): Promise<ProcessPaymentResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`payment-webhook:${event.id}`]);
    const duplicate = await client.query('SELECT 1 FROM payment_webhook_events WHERE provider_event_id = $1', [event.id]);
    if (duplicate.rowCount) {
      await client.query('COMMIT');
      return 'duplicate';
    }
    const order = await client.query<{ total: string; status: string }>(
      'SELECT total, status FROM orders WHERE id = $1 FOR UPDATE', [event.data.order_id]
    );
    if (!order.rowCount) {
      await client.query('ROLLBACK');
      return 'order_not_found';
    }
    if (Number(order.rows[0].total) !== event.data.amount) {
      await client.query('ROLLBACK');
      return 'amount_mismatch';
    }
    await client.query(
      'INSERT INTO payment_webhook_events (provider_event_id, event_type, order_id, payload) VALUES ($1, $2, $3, $4)',
      [event.id, event.type, event.data.order_id, JSON.stringify(event)]
    );
    await client.query(
      `INSERT INTO order_payments (id, order_id, provider_event_id, status)
       VALUES ($1, $2, $3, 'SUCCEEDED')
       ON CONFLICT (provider_event_id) DO NOTHING`,
      [randomUUID(), event.data.order_id, event.id]
    );
    if (order.rows[0].status === 'PENDING_PAYMENT') {
      await client.query("UPDATE orders SET status = 'PLACED', updated_at = now() WHERE id = $1", [event.data.order_id]);
      await client.query(
        "INSERT INTO order_tracking_events (order_id, event_type, status) VALUES ($1, 'STATUS', 'PLACED')",
        [event.data.order_id]
      );
    }
    await client.query('COMMIT');
    return 'processed';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
