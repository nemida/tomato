import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { verifyToken } from '../auth/tokens';
import { calculateEtaMinutes } from './eta';
import { getOrderOwner, getTrackingSnapshot } from './repository';
import { trackingEvents } from './events';

export function createTrackingSocket(httpServer: HttpServer): Server {
  const io = new Server(httpServer, { cors: { origin: false } });
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string') return next(new Error('Bearer token required'));
    try {
      socket.data.actor = verifyToken(token);
      next();
    } catch {
      next(new Error('Invalid or expired bearer token'));
    }
  });

  io.on('connection', (socket) => {
    socket.on('order:subscribe', async (orderId: unknown, acknowledge?: (result: { ok: boolean; error?: string }) => void) => {
      if (typeof orderId !== 'string') {
        acknowledge?.({ ok: false, error: 'Invalid order id' });
        return;
      }
      const owner = await getOrderOwner(orderId).catch(() => undefined);
      if (!owner) {
        acknowledge?.({ ok: false, error: 'Order not found' });
        return;
      }
      const actor = socket.data.actor as { id: string; role: string };
      if (actor.role !== 'admin' && actor.id !== owner.customerId && actor.id !== owner.restaurantId && actor.id !== owner.riderId) {
        acknowledge?.({ ok: false, error: 'Insufficient permissions' });
        return;
      }
      await socket.join(`order:${orderId}`);
      const snapshot = await getTrackingSnapshot(orderId);
      if (snapshot) socket.emit('order:snapshot', { ...snapshot, etaMinutes: await calculateEtaMinutes(orderId) });
      acknowledge?.({ ok: true });
    });
  });

  const publish = async (orderId: string): Promise<void> => {
    const snapshot = await getTrackingSnapshot(orderId).catch(() => undefined);
    if (snapshot) io.to(`order:${orderId}`).emit('order:update', { ...snapshot, etaMinutes: await calculateEtaMinutes(orderId).catch(() => null) });
  };
  trackingEvents.on('tracking-update', publish);
  io.on('close', () => trackingEvents.off('tracking-update', publish));
  return io;
}
