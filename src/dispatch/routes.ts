import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../auth/middleware';
import { HttpError } from '../middleware/error-handler';
import { acceptOffer, listRiderOffers } from './repository';

export const dispatchRouter = Router();
const riderIdSchema = z.string().min(1).max(128);
const offerIdSchema = z.string().uuid();

dispatchRouter.get('/:id/offers', authenticate, async (request, response, next) => {
  try {
    const riderId = riderIdSchema.safeParse(request.params.id);
    if (!riderId.success) return next(new HttpError(400, 'Invalid rider id', 'VALIDATION_ERROR'));
    if (request.actor!.role !== 'rider' || request.actor!.id !== riderId.data) {
      return next(new HttpError(403, 'Riders may view only their own offers', 'FORBIDDEN'));
    }
    const offers = await listRiderOffers(riderId.data);
    response.json({ offers: offers.map((offer) => ({
      offer_id: offer.offerId,
      order_id: offer.orderId,
      offered_at: offer.offeredAt,
      expires_at: offer.expiresAt
    })) });
  } catch (error) {
    next(error);
  }
});

dispatchRouter.post('/:id/offers/:offerId/accept', authenticate, async (request, response, next) => {
  try {
    const riderId = riderIdSchema.safeParse(request.params.id);
    const offerId = offerIdSchema.safeParse(request.params.offerId);
    if (!riderId.success || !offerId.success) return next(new HttpError(400, 'Invalid rider or offer id', 'VALIDATION_ERROR'));
    if (request.actor!.role !== 'rider' || request.actor!.id !== riderId.data) {
      return next(new HttpError(403, 'Riders may accept only their own offers', 'FORBIDDEN'));
    }
    const result = await acceptOffer(offerId.data, riderId.data);
    if (result === 'not_found') return next(new HttpError(404, 'Offer not found', 'NOT_FOUND'));
    if (result === 'expired') return next(new HttpError(409, 'Offer has expired', 'OFFER_EXPIRED'));
    if (result === 'already_assigned') return next(new HttpError(409, 'Order is no longer available', 'ORDER_ALREADY_ASSIGNED'));
    if (result === 'capacity') return next(new HttpError(409, 'Rider is offline or at capacity', 'RIDER_UNAVAILABLE'));
    response.json({ status: 'accepted' });
  } catch (error) {
    next(error);
  }
});
