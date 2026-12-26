import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../auth/middleware';
import { HttpError } from '../middleware/error-handler';
import { calculateEtaMinutes } from './eta';
import { trackingEvents } from './events';
import { getEventsAfter, getOrderOwner, getTrackingSnapshot } from './repository';

export const trackingRouter = Router();
const orderIdSchema = z.string().uuid();

function mayTrack(actor: { id: string; role: string }, owner: { customerId: string; restaurantId: string; riderId: string | null }): boolean {
  return actor.role === 'admin' || actor.id === owner.customerId || actor.id === owner.restaurantId || actor.id === owner.riderId;
}

trackingRouter.get('/orders/:id/track', authenticate, async (request, response, next) => {
  const parsedId = orderIdSchema.safeParse(request.params.id);
  if (!parsedId.success) return next(new HttpError(400, 'Invalid order id', 'VALIDATION_ERROR'));
  const orderId = parsedId.data;
  try {
    const owner = await getOrderOwner(orderId);
    if (!owner) return next(new HttpError(404, 'Order not found', 'NOT_FOUND'));
    if (!mayTrack(request.actor!, owner)) return next(new HttpError(403, 'Insufficient permissions', 'FORBIDDEN'));
    const snapshot = await getTrackingSnapshot(orderId);
    if (!snapshot) return next(new HttpError(404, 'Order not found', 'NOT_FOUND'));

    let lastEventId = 0;
    const resumeId = Number(request.header('Last-Event-ID') ?? 0);
    if (Number.isSafeInteger(resumeId) && resumeId > 0) lastEventId = resumeId;
    let closed = false;
    let sending = false;
    let heartbeat: NodeJS.Timeout | undefined;

    response.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    response.flushHeaders();
    response.write(`event: snapshot\ndata: ${JSON.stringify({ ...snapshot, etaMinutes: await calculateEtaMinutes(orderId) })}\n\n`);

    const sendPending = async (): Promise<void> => {
      if (closed || sending) return;
      sending = true;
      try {
        const events = await getEventsAfter(orderId, lastEventId);
        for (const event of events) {
          lastEventId = Number(event.id);
          const payload = {
            id: event.id,
            type: event.event_type.toLowerCase(),
            status: event.status,
            location: event.latitude !== null && event.longitude !== null ? { lat: event.latitude, lng: event.longitude } : null,
            etaMinutes: event.eta_minutes,
            createdAt: event.created_at.toISOString()
          };
          response.write(`id: ${event.id}\nevent: ${event.event_type.toLowerCase()}\ndata: ${JSON.stringify(payload)}\n\n`);
        }
      } catch (error) {
        response.destroy(error instanceof Error ? error : undefined);
      } finally {
        sending = false;
      }
    };

    const onEvent = (): void => { void sendPending(); };
    const cleanup = (): void => {
      closed = true;
      trackingEvents.off(orderId, onEvent);
      if (heartbeat) clearInterval(heartbeat);
    };
    trackingEvents.on(orderId, onEvent);
    request.on('close', cleanup);
    response.on('close', cleanup);
    heartbeat = setInterval(() => { if (!closed) response.write(': heartbeat\n\n'); }, 15000);
    heartbeat.unref();
    await sendPending();
  } catch (error) {
    if (!response.headersSent) next(error);
    else response.destroy(error instanceof Error ? error : undefined);
  }
});
