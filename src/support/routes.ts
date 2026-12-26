import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../auth/middleware';
import { HttpError } from '../middleware/error-handler';
import { answerSupportQuestion } from './assistant';
import { getSupportOrderFacts } from './repository';

export const supportRouter = Router();
const requestSchema = z.object({ order_id: z.string().uuid(), question: z.string().trim().min(3).max(1000) });

supportRouter.post('/ask', authenticate, async (request, response, next) => {
  try {
    const parsed = requestSchema.safeParse(request.body);
    if (!parsed.success) return next(parsed.error);
    const facts = await getSupportOrderFacts(parsed.data.order_id);
    if (!facts) return next(new HttpError(404, 'Order not found', 'NOT_FOUND'));
    if (request.actor!.role !== 'admin' && request.actor!.id !== facts.customerId) {
      return next(new HttpError(403, 'Only the order customer or an admin may request support', 'FORBIDDEN'));
    }
    const result = await answerSupportQuestion(parsed.data.question, facts);
    response.json({ order_id: facts.id, ...result });
  } catch (error) {
    next(error);
  }
});
