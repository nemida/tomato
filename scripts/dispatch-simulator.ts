import { randomUUID } from 'node:crypto';
import { pool } from '../src/db/pool';
import { acceptOffer, offerNextRider } from '../src/dispatch/repository';

const args = new Map<string, string>();
for (const argument of process.argv.slice(2)) {
  const match = /^--([a-z-]+)(?:=(.*))?$/.exec(argument);
  if (!match || !['riders', 'orders', 'duration-seconds', 'dry-run', 'write-to-db'].includes(match[1])) {
    throw new Error(`Unknown or invalid option: ${argument}`);
  }
  if (args.has(match[1])) throw new Error(`Duplicate option: --${match[1]}`);
  args.set(match[1], match[2] ?? 'true');
}
const riderCount = Number(args.get('riders') ?? 100);
const orderCount = Number(args.get('orders') ?? 300);
const durationSeconds = Number(args.get('duration-seconds') ?? 120);
const dryRun = args.get('dry-run') === 'true';
const writeToDb = args.get('write-to-db') === 'true';
const center = { lat: 40.7128, lng: -74.006 };
const prefix = `sim-${randomUUID()}`;

if (!Number.isInteger(riderCount) || riderCount < 1 || riderCount > 1000 || !Number.isInteger(orderCount) || orderCount < 1 || orderCount > 5000) {
  throw new Error('Use --riders=1..1000 and --orders=1..5000');
}
if (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 3600) {
  throw new Error('Use --duration-seconds=1..3600');
}
if (dryRun && writeToDb) throw new Error('--dry-run and --write-to-db cannot be combined');
if (!dryRun && !writeToDb) throw new Error('Database writes require explicit --write-to-db=true');

interface SimOrder { id: string; index: number }
interface SimRider { id: string; lat: number; lng: number; index: number }

async function main(): Promise<void> {
  if (dryRun) {
    console.log(JSON.stringify({ mode: 'dry-run', riders: riderCount, orders: orderCount, durationSeconds, center }, null, 2));
    await pool.end();
    return;
  }

  console.warn(`Writing simulation data with prefix ${prefix}; cleanup must be restricted to that exact prefix.`);
  const client = await pool.connect();
  const startedAt = Date.now();
  const restaurantId = `${prefix}-restaurant`;
  const riders: SimRider[] = [];
  const orders: SimOrder[] = [];
  let committed = false;
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO restaurant_locations (restaurant_id, location, latitude, longitude)
       VALUES ($1, ST_SetSRID(ST_MakePoint($3,$2),4326)::geography, $2, $3)`,
      [restaurantId, center.lat, center.lng]
    );
    for (let index = 0; index < riderCount; index += 1) {
      const rider = { id: `${prefix}-rider-${index}`, lat: center.lat + (Math.random() - 0.5) * 0.01, lng: center.lng + (Math.random() - 0.5) * 0.01, index };
      riders.push(rider);
      await client.query(
        `INSERT INTO rider_locations (rider_id, location, latitude, longitude, capacity, last_ping_at)
         VALUES ($1, ST_SetSRID(ST_MakePoint($3,$2),4326)::geography, $2, $3, 1, now())`,
        [rider.id, rider.lat, rider.lng]
      );
    }
    for (let index = 0; index < orderCount; index += 1) {
      const id = randomUUID();
      orders.push({ id, index });
      await client.query(
        `INSERT INTO orders (id, customer_id, restaurant_id, status, total, items)
         VALUES ($1, $2, $3, 'READY', 15.00, '[]'::jsonb)`,
        [id, `${prefix}-customer-${index}`, restaurantId]
      );
    }
    await client.query('COMMIT');
    committed = true;

    let completedOrderCount = 0;
    let acceptAttempts = 0;
    let movementUpdates = 0;
    let peakActiveOrdersPerRider = 0;
    const nextOrderAt = new Map<string, number>();
    const pendingOrders = [...orders];
    const inFlightDeliveries = new Map<string, number>();
    const deadline = startedAt + durationSeconds * 1000;
    while (Date.now() < deadline && (completedOrderCount < orderCount || inFlightDeliveries.size > 0)) {
      const now = Date.now();
      const deliveredIds: string[] = [];
      for (const [orderId, deliverAt] of inFlightDeliveries.entries()) {
        if (deliverAt <= now) deliveredIds.push(orderId);
      }
      if (deliveredIds.length > 0) {
        await pool.query(
          "UPDATE orders SET status = 'DELIVERED', updated_at = now() WHERE id = ANY($1::uuid[])",
          [deliveredIds]
        );
        for (const orderId of deliveredIds) inFlightDeliveries.delete(orderId);
      }

      const riderIds: string[] = [];
      const riderLats: number[] = [];
      const riderLngs: number[] = [];
      for (const rider of riders) {
        const angle = (now / 4000 + rider.index) % (Math.PI * 2);
        rider.lat = center.lat + Math.sin(angle) * 0.004;
        rider.lng = center.lng + Math.cos(angle) * 0.004;
        riderIds.push(rider.id);
        riderLats.push(rider.lat);
        riderLngs.push(rider.lng);
      }
      await pool.query(
        `UPDATE rider_locations rl
         SET location = ST_SetSRID(ST_MakePoint(u.lng, u.lat), 4326)::geography,
             latitude = u.lat, longitude = u.lng, last_ping_at = now(), updated_at = now()
         FROM unnest($1::text[], $2::double precision[], $3::double precision[]) AS u(id, lat, lng)
         WHERE rl.rider_id = u.id`,
        [riderIds, riderLats, riderLngs]
      );
      movementUpdates += riders.length;

      if (Date.now() >= deadline) break;

      const batchSize = Math.min(riderCount, pendingOrders.length);
      for (let i = 0; i < pendingOrders.length && acceptAttempts < completedOrderCount + batchSize; i += 1) {
        if (Date.now() >= deadline) break;
        const order = pendingOrders[i];
        if ((nextOrderAt.get(order.id) ?? 0) > now) continue;
        const offer = await offerNextRider(order.id);
        if (!offer) continue;
        acceptAttempts += 1;
        const accepted = await acceptOffer(offer.offerId, offer.riderId);
        if (accepted === 'accepted') {
          completedOrderCount += 1;
          inFlightDeliveries.set(order.id, Date.now() + 1000);
          pendingOrders.splice(i, 1);
          i -= 1;
        } else {
          nextOrderAt.set(order.id, now + 250);
        }
      }

      if (Date.now() >= deadline) break;

      const tickActive = await pool.query<{ max_active: string }>(
        `SELECT COALESCE(max(active_count), 0)::text AS max_active FROM (
           SELECT count(*) AS active_count
           FROM orders
           WHERE customer_id LIKE $1 AND assigned_rider_id IS NOT NULL AND status IN ('ACCEPTED', 'READY', 'PICKED_UP')
           GROUP BY assigned_rider_id
         ) workloads`,
        [`${prefix}-customer-%`]
      );
      peakActiveOrdersPerRider = Math.max(peakActiveOrdersPerRider, Number(tickActive.rows[0].max_active));

      if (completedOrderCount >= orderCount && inFlightDeliveries.size === 0) break;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(1000, remainingMs)));
    }

    const safety = await pool.query<{ assigned_orders: string; duplicate_assignments: string; active_at_end: string; max_capacity: string }>(
      `SELECT
         (SELECT count(*) FROM orders WHERE customer_id LIKE $1 AND assigned_rider_id IS NOT NULL)::text AS assigned_orders,
         (SELECT count(*) FROM (SELECT id FROM orders WHERE customer_id LIKE $1 AND assigned_rider_id IS NOT NULL GROUP BY id HAVING count(DISTINCT assigned_rider_id) > 1) duplicate_rows)::text AS duplicate_assignments,
         (SELECT COALESCE(max(active_count),0) FROM (
            SELECT count(*) AS active_count FROM orders WHERE customer_id LIKE $1 AND assigned_rider_id IS NOT NULL AND status IN ('ACCEPTED','READY','PICKED_UP') GROUP BY assigned_rider_id
          ) workloads)::text AS active_at_end,
         (SELECT COALESCE(max(capacity),0) FROM rider_locations WHERE rider_id LIKE $2)::text AS max_capacity`,
      [`${prefix}-customer-%`, `${prefix}-rider-%`]
    );
    console.log(JSON.stringify({
      mode: 'moving-rider-dispatch-simulation', riders: riderCount, orders: orderCount,
      durationSeconds, elapsedMs: Date.now() - startedAt, riderMovementUpdates: movementUpdates,
      acceptAttempts, completedOrders: completedOrderCount, assignedOrders: Number(safety.rows[0].assigned_orders),
      duplicateAssignments: Number(safety.rows[0].duplicate_assignments),
      peakActiveOrdersPerRider,
      maxActiveOrdersPerRiderAtEnd: Number(safety.rows[0].active_at_end),
      maxRiderCapacity: Number(safety.rows[0].max_capacity), prefix,
      note: 'Writes persistent rows. Review and clean only rows matching this exact sim-* prefix.'
    }, null, 2));
  } catch (error) {
    if (!committed) await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
