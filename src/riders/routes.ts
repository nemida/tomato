import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../auth/middleware';
import { HttpError } from '../middleware/error-handler';
import { getRiderLocation, saveLocation } from './repository';
import { pool } from '../db/pool';
import { calculateEtaMinutes } from '../tracking/eta';
import { trackingEvents } from '../tracking/events';
import { appendLocationEvent } from '../tracking/repository';

export const ridersRouter = Router();

const riderIdSchema = z.string().min(1).max(128);
const locationSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180)
});

ridersRouter.post('/:id/location', authenticate, async (request, response, next) => {
  try {
    const idResult = riderIdSchema.safeParse(request.params.id);
    if (!idResult.success) return next(new HttpError(400, 'Invalid rider id', 'VALIDATION_ERROR'));
    if (request.actor!.role !== 'rider' || request.actor!.id !== idResult.data) {
      return next(new HttpError(403, 'Riders may update only their own location', 'FORBIDDEN'));
    }
    const parsed = locationSchema.safeParse(request.body);
    if (!parsed.success) return next(parsed.error);
    const location = await saveLocation(idResult.data, parsed.data.lat, parsed.data.lng);
    const activeOrders = await pool.query<{ id: string }>(
      "SELECT id FROM orders WHERE assigned_rider_id = $1 AND status IN ('ACCEPTED', 'READY', 'PICKED_UP')",
      [idResult.data]
    );
    for (const order of activeOrders.rows) {
      const eta = await calculateEtaMinutes(order.id);
      await appendLocationEvent(order.id, location.latitude, location.longitude, eta);
      trackingEvents.emit(order.id);
      trackingEvents.emit('tracking-update', order.id);
    }
    response.status(200).json({
      rider_id: location.riderId,
      location: { lat: location.latitude, lng: location.longitude },
      last_ping_at: location.lastPingAt
    });
  } catch (error) {
    next(error);
  }
});

ridersRouter.get('/:id/location', authenticate, async (request, response, next) => {
  try {
    const idResult = riderIdSchema.safeParse(request.params.id);
    if (!idResult.success) return next(new HttpError(400, 'Invalid rider id', 'VALIDATION_ERROR'));
    if (request.actor!.role !== 'admin' && request.actor!.id !== idResult.data) {
      return next(new HttpError(403, 'Insufficient permissions', 'FORBIDDEN'));
    }
    const location = await getRiderLocation(idResult.data);
    if (!location) return next(new HttpError(404, 'Rider location not found', 'NOT_FOUND'));
    response.json({
      rider_id: location.riderId,
      location: { lat: location.latitude, lng: location.longitude },
      last_ping_at: location.lastPingAt
    });
  } catch (error) {
    next(error);
  }
});
