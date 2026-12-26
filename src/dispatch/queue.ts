import { Queue } from 'bullmq';
import { env } from '../config/env';

export interface DispatchJob {
  orderId: string;
  offerId?: string;
}

let dispatchQueueInstance: Queue<DispatchJob> | undefined;

export function getDispatchQueue(): Queue<DispatchJob> {
  if (!dispatchQueueInstance) {
    dispatchQueueInstance = new Queue<DispatchJob>('order-dispatch', {
      connection: { url: env.REDIS_URL, maxRetriesPerRequest: null }
    });
  }
  return dispatchQueueInstance;
}

export async function closeDispatchQueue(): Promise<void> {
  if (!dispatchQueueInstance) return;
  const instance = dispatchQueueInstance;
  dispatchQueueInstance = undefined;
  await instance.close();
}

export async function enqueueDispatch(orderId: string): Promise<void> {
  await getDispatchQueue().add('dispatch-order', { orderId }, {
    jobId: `dispatch:${orderId}`,
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: 1000,
    removeOnFail: 5000
  });
}

export async function enqueueNextDispatch(orderId: string): Promise<void> {
  await getDispatchQueue().add('dispatch-order', { orderId }, {
    jobId: `dispatch:${orderId}:${Date.now()}`,
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: 1000,
    removeOnFail: 5000
  });
}
