import { Worker } from 'bullmq';
import { env } from '../config/env';
import { closeDispatchQueue, enqueueNextDispatch, getDispatchQueue, type DispatchJob } from './queue';
import { expireOffer, offerNextRider } from './repository';

const connection = { url: env.REDIS_URL, maxRetriesPerRequest: null };

export const dispatchWorker = new Worker<DispatchJob>(
  'order-dispatch',
  async (job) => {
    if (job.name === 'dispatch-order') {
      const offer = await offerNextRider(job.data.orderId);
      if (!offer) return;
      await getDispatchQueue().add('expire-offer', { orderId: offer.orderId, offerId: offer.offerId }, {
        jobId: `expire:${offer.offerId}`,
        delay: Math.max(0, new Date(offer.expiresAt).getTime() - Date.now()),
        removeOnComplete: 1000,
        removeOnFail: 5000
      });
    } else if (job.name === 'expire-offer' && job.data.offerId) {
      const expiredOrderId = await expireOffer(job.data.offerId);
      if (expiredOrderId) await enqueueNextDispatch(expiredOrderId);
    }
  },
  { connection, concurrency: 10 }
);

export async function closeDispatchWorker(): Promise<void> {
  await dispatchWorker.close();
  await closeDispatchQueue();
}
