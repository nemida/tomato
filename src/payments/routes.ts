import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { HttpError } from '../middleware/error-handler';
import { processPaymentEvent } from './repository';

export const paymentsRouter = Router();

const eventSchema = z.object({
  id: z.string().min(1).max(255),
  type: z.string().min(1).max(128),
  data: z.object({ order_id: z.string().uuid(), amount: z.number().nonnegative() })
});
const signatureSchema = z.string().regex(/^t=\d+,v1=[a-f0-9]{64}$/i);

paymentsRouter.post('/webhook', async (request, response, next) => {
  try {
    const rawBody = Buffer.isBuffer(request.body) ? request.body : undefined;
    const signatureHeader = request.header('X-Signature');
    const signature = signatureSchema.safeParse(signatureHeader);
    if (!rawBody || !signature.success) {
      return next(new HttpError(400, 'A raw JSON body and valid X-Signature are required', 'INVALID_WEBHOOK'));
    }

    const [timestampPart, signaturePart] = signature.data.split(',');
    const timestamp = Number(timestampPart.slice(2));
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 300) {
      return next(new HttpError(401, 'Webhook timestamp is outside the allowed window', 'INVALID_WEBHOOK_SIGNATURE'));
    }
    const expected = createHmac('sha256', env.PAYMENT_WEBHOOK_SECRET)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest();
    const received = Buffer.from(signaturePart.slice(3), 'hex');
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      return next(new HttpError(401, 'Webhook signature verification failed', 'INVALID_WEBHOOK_SIGNATURE'));
    }

    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return next(new HttpError(400, 'Webhook body is not valid JSON', 'INVALID_WEBHOOK'));
    }
    const parsed = eventSchema.safeParse(json);
    if (!parsed.success) return next(parsed.error);
    if (parsed.data.type !== 'payment.succeeded') {
      return next(new HttpError(400, 'Unsupported payment event type', 'UNSUPPORTED_WEBHOOK_EVENT'));
    }

    const result = await processPaymentEvent(parsed.data);
    if (result === 'order_not_found') return next(new HttpError(404, 'Order not found', 'NOT_FOUND'));
    if (result === 'amount_mismatch') return next(new HttpError(409, 'Payment amount does not match order total', 'PAYMENT_AMOUNT_MISMATCH'));
    response.status(200).json({ received: true, duplicate: result === 'duplicate' });
  } catch (error) {
    next(error);
  }
});
