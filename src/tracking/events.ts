import { EventEmitter } from 'node:events';
import { Client } from 'pg';
import { env } from '../config/env';

export const trackingEvents = new EventEmitter();
trackingEvents.setMaxListeners(0);
let listener: Client | undefined;
let reconnectTimer: NodeJS.Timeout | undefined;
let stopping = false;

export async function startTrackingEventListener(): Promise<void> {
  if (listener || stopping) return;
  const client = new Client({ connectionString: env.DATABASE_URL });
  listener = client;
  client.on('notification', (message) => {
    if (message.channel === 'order_tracking_events' && message.payload) {
      trackingEvents.emit(message.payload);
      trackingEvents.emit('tracking-update', message.payload);
    }
  });
  client.on('error', () => {
    if (listener === client) listener = undefined;
    if (!stopping && !reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        void startTrackingEventListener().catch(() => undefined);
      }, 1000);
      reconnectTimer.unref();
    }
  });
  try {
    await client.connect();
    await client.query('LISTEN order_tracking_events');
  } catch (error) {
    if (listener === client) listener = undefined;
    await client.end().catch(() => undefined);
    throw error;
  }
}

export async function stopTrackingEventListener(): Promise<void> {
  stopping = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  const current = listener;
  listener = undefined;
  if (current) await current.end().catch(() => undefined);
  stopping = false;
}
