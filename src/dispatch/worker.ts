import { Worker } from 'bullmq';
import { env } from '../config/env';
import { closeDispatchQueue, enqueueNextDispatch, getDispatchQueue, type DispatchJob } from './queue';
import { expireOffer, findBatchForReadyOrder, offerNextRider } from './repository';
import { pool } from '../db/pool';

const connection = { url: env.REDIS_URL, maxRetriesPerRequest: null };

export const dispatchWorker = new Worker<DispatchJob>(
  'order-dispatch',
  async (job) => {
    if (job.name === 'dispatch-order') {
      const batch = await findBatchForReadyOrder(job.data.orderId);
      if (batch?.offerId && batch.expiresAt) {
        await getDispatchQueue().add('expire-offer', { orderId: batch.orderIds[0], offerId: batch.offerId }, {
          jobId: `expire:${batch.offerId}`,
          delay: Math.max(0, new Date(batch.expiresAt).getTime() - Date.now()),
          removeOnComplete: 1000,
          removeOnFail: 5000
        });
        return;
      }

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
      if (expiredOrderId) {
        await enqueueNextDispatch(expiredOrderId);
        const routeOrders = await pool.query<{ id: string }>(
          `SELECT id FROM orders WHERE id <> $1 AND status='READY' AND assigned_rider_id IS NULL AND route_id IS NULL
           AND restaurant_id IN (SELECT restaurant_id FROM orders WHERE id=$1)`,
          [expiredOrderId]
        );
        for (const routeOrder of routeOrders.rows) await enqueueNextDispatch(routeOrder.id);
      }
    }
  },
  { connection, concurrency: 10 }
);

export async function closeDispatchWorker(): Promise<void> {
  await dispatchWorker.close();
  await closeDispatchQueue();
}
