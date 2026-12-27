import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, authorize } from '../auth/middleware';
import { HttpError } from '../middleware/error-handler';
import { createOrder, getOrder, transitionOrder } from './repository';

const createOrderSchema = z.object({
  restaurant_id: z.string().min(1).max(128),
  currency: z.string().length(3).default('USD'),
  items: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    quantity: z.number().int().min(1).max(100),
    unit_price: z.number().positive().max(100000)
  })).min(1).max(100)
});

const orderIdSchema = z.string().uuid();

const statusSchema = z.object({
  status: z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']),
  reason: z.string().trim().min(1).max(500).optional()
});

export const ordersRouter = Router();

ordersRouter.post('/', authenticate, authorize('customer'), async (request, response, next) => {
  try {
    const parsed = createOrderSchema.safeParse(request.body);
    if (!parsed.success) return next(parsed.error);
    const key = request.header('Idempotency-Key');
    if (!key || key.length > 200) {
      return next(new HttpError(400, 'A valid Idempotency-Key header is required', 'VALIDATION_ERROR'));
    }
    const items = parsed.data.items.map((item) => ({ name: item.name, quantity: item.quantity, unitPrice: item.unit_price }));
    const requestHash = createHash('sha256').update(JSON.stringify(parsed.data)).digest('hex');
    const result = await createOrder({
      customerId: request.actor!.id,
      restaurantId: parsed.data.restaurant_id,
      items,
      currency: parsed.data.currency.toUpperCase(),
      idempotencyKey: key,
      requestHash
    });
    if ('conflict' in result) {
      return next(new HttpError(409, 'Idempotency-Key was already used with a different request', 'IDEMPOTENCY_CONFLICT'));
    }
    response.status(result.replayed ? 200 : 201).json({ order: serializeOrder(result.order) });
  } catch (error) {
    next(error);
  }
});

ordersRouter.get('/:id', authenticate, async (request, response, next) => {
  try {
    const id = orderIdSchema.safeParse(request.params.id);
    if (!id.success) return next(new HttpError(400, 'Invalid order id', 'VALIDATION_ERROR'));
    const order = await getOrder(id.data);
    if (!order) return next(new HttpError(404, 'Order not found', 'NOT_FOUND'));
    if (request.actor!.role !== 'admin' && ![order.customerId, order.restaurantId].includes(request.actor!.id)) {
      return next(new HttpError(403, 'Insufficient permissions', 'FORBIDDEN'));
    }
    response.json({ order: serializeOrder(order) });
  } catch (error) {
    next(error);
  }
});

ordersRouter.post('/:id/status', authenticate, async (request, response, next) => {
  try {
    const parsed = statusSchema.safeParse(request.body);
    if (!parsed.success) return next(parsed.error);
    const allowedRoles: readonly string[] = parsed.data.status === 'CANCELLED' ? ['customer', 'restaurant'] : ['restaurant', 'rider'];
    if (!allowedRoles.includes(request.actor!.role) && request.actor!.role !== 'admin') {
      return next(new HttpError(403, 'Insufficient permissions', 'FORBIDDEN'));
    }
    const id = orderIdSchema.safeParse(request.params.id);
    if (!id.success) return next(new HttpError(400, 'Invalid order id', 'VALIDATION_ERROR'));
    const result = await transitionOrder(
      id.data,
      parsed.data.status,
      request.actor!.id,
      request.actor!.role,
      parsed.data.reason
    );
    if (result.missing) return next(new HttpError(404, 'Order not found', 'NOT_FOUND'));
    if (result.paymentRequired) return next(new HttpError(409, 'Payment must succeed before order placement', 'PAYMENT_REQUIRED'));
    if (result.invalid) return next(new HttpError(409, 'Order transition is not allowed for this actor or state', 'INVALID_ORDER_TRANSITION'));
    response.json({ order: serializeOrder(result.order!) });
  } catch (error) {
    next(error);
  }
});

function serializeOrder(order: NonNullable<Awaited<ReturnType<typeof getOrder>>>) {
  return {
    id: order.id,
    customer_id: order.customerId,
    restaurant_id: order.restaurantId,
    status: order.status,
    total: order.total,
    currency: order.currency,
    items: order.items.map((item) => ({ name: item.name, quantity: item.quantity, unit_price: item.unitPrice })),
    cancellation_reason: order.cancellationReason,
    created_at: order.createdAt,
    updated_at: order.updatedAt,
    ...(order.surgeMultiplier !== undefined ? { surge_multiplier: order.surgeMultiplier } : {})
  };
}
