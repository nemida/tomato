import { env } from '../config/env';
import type { SupportOrderFacts } from './repository';

export interface SupportAnswer {
  answer: string;
  delayReason: 'NOT_LATE' | 'WAITING_FOR_RESTAURANT' | 'WAITING_FOR_RIDER' | 'RIDER_EN_ROUTE' | 'LOCATION_UNAVAILABLE' | 'UNKNOWN';
  sources: string[];
}

function fallbackAnswer(question: string, facts: SupportOrderFacts): SupportAnswer {
  const normalized = question.toLowerCase();
  const askingLate = normalized.includes('late') || normalized.includes('why');
  if (askingLate) {
    if (facts.status === 'PENDING_PAYMENT') {
      return { answer: 'This order is waiting for payment confirmation. It has not been accepted yet.', delayReason: 'WAITING_FOR_RESTAURANT', sources: ['order.status'] };
    }
    if (facts.status === 'PLACED' || facts.status === 'ACCEPTED') {
      return { answer: 'The restaurant has not marked this order ready for pickup yet.', delayReason: 'WAITING_FOR_RESTAURANT', sources: ['order.status'] };
    }
    if (facts.status === 'READY' && !facts.assignedRiderId) {
      return { answer: 'The order is ready, and dispatch is still looking for an available rider.', delayReason: 'WAITING_FOR_RIDER', sources: ['order.status', 'order.assigned_rider_id'] };
    }
    if (facts.assignedRiderId && !facts.riderLocation) {
      return { answer: 'A rider is assigned, but their location is not currently available. I can’t verify an ETA right now.', delayReason: 'LOCATION_UNAVAILABLE', sources: ['order.assigned_rider_id', 'rider.last_ping_at'] };
    }
    if (facts.status === 'PICKED_UP' && facts.etaMinutes !== null) {
      return { answer: `The order is on the way. The current estimated travel time is about ${facts.etaMinutes} minute(s).`, delayReason: 'RIDER_EN_ROUTE', sources: ['order.status', 'rider.location', 'eta'] };
    }
    return { answer: `The latest recorded order status is ${facts.status}. There is not enough data to determine a delay reason.`, delayReason: 'UNKNOWN', sources: ['order.status'] };
  }

  if (facts.status === 'DELIVERED') {
    return { answer: 'The order is marked delivered.', delayReason: 'NOT_LATE', sources: ['order.status'] };
  }
  if (facts.riderLocation && facts.etaMinutes !== null) {
    return { answer: `The order status is ${facts.status}. The assigned rider’s latest location is available, with an estimated travel time of about ${facts.etaMinutes} minute(s).`, delayReason: 'RIDER_EN_ROUTE', sources: ['order.status', 'rider.location', 'eta'] };
  }
  if (facts.assignedRiderId) {
    return { answer: `The order status is ${facts.status}. A rider is assigned, but there is no recent location ping to provide a current ETA.`, delayReason: 'LOCATION_UNAVAILABLE', sources: ['order.status', 'order.assigned_rider_id', 'rider.last_ping_at'] };
  }
  return { answer: `The latest recorded order status is ${facts.status}. No rider is currently assigned.`, delayReason: facts.status === 'READY' ? 'WAITING_FOR_RIDER' : 'WAITING_FOR_RESTAURANT', sources: ['order.status', 'order.assigned_rider_id'] };
}

export async function answerSupportQuestion(question: string, facts: SupportOrderFacts): Promise<SupportAnswer> {
  if (!env.SUPPORT_AI_API_KEY) return fallbackAnswer(question, facts);

  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.SUPPORT_AI_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: env.SUPPORT_AI_MODEL,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: 'Answer order support questions using only the supplied JSON facts. Never infer or invent a status, location, ETA, or cause. If facts are insufficient, say so. Return JSON with keys answer and delayReason. delayReason must be one of NOT_LATE, WAITING_FOR_RESTAURANT, WAITING_FOR_RIDER, RIDER_EN_ROUTE, LOCATION_UNAVAILABLE, UNKNOWN.'
          },
          { role: 'user', content: JSON.stringify({ question, orderFacts: facts }) }
        ]
      })
    });
    if (!response.ok) return fallbackAnswer(question, facts);
    const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const content = data.choices?.[0]?.message?.content;
    if (!content) return fallbackAnswer(question, facts);
    const parsed = JSON.parse(content) as { answer?: unknown; delayReason?: unknown };
    const allowedReasons: SupportAnswer['delayReason'][] = ['NOT_LATE', 'WAITING_FOR_RESTAURANT', 'WAITING_FOR_RIDER', 'RIDER_EN_ROUTE', 'LOCATION_UNAVAILABLE', 'UNKNOWN'];
    if (typeof parsed.answer !== 'string' || !allowedReasons.includes(parsed.delayReason as SupportAnswer['delayReason'])) {
      return fallbackAnswer(question, facts);
    }
    return { answer: parsed.answer, delayReason: parsed.delayReason as SupportAnswer['delayReason'], sources: ['order.status', 'rider.location', 'eta'] };
  } catch {
    return fallbackAnswer(question, facts);
  }
}
