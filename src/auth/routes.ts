import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { pool } from '../db/pool';
import { HttpError } from '../middleware/error-handler';
import { authenticate, authorize } from './middleware';
import { issueToken } from './tokens';
import { roles } from './types';
import { createUser, verifyCredentials } from './store';

const credentialsSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(12).max(128)
});

const roleSchema = z.enum(roles);
export const authRouter = Router();

function parseCredentials(body: unknown) {
  const result = credentialsSchema.safeParse(body);
  if (!result.success) throw result.error;
  return result.data;
}

authRouter.post('/register', async (request, response, next) => {
  try {
    const credentials = parseCredentials(request.body);
    const role = roleSchema.safeParse(request.body?.role);
    if (!role.success || role.data === 'admin') {
      throw new HttpError(400, 'A valid non-admin role is required', 'VALIDATION_ERROR');
    }
    const user = await createUser(credentials.email, credentials.password, role.data);
    if (!user) throw new HttpError(409, 'Email is already registered', 'CONFLICT');
    response.status(201).json({ user, token: issueToken(user) });
  } catch (error) {
    next(error);
  }
});

authRouter.post('/login', async (request, response, next) => {
  try {
    const credentials = parseCredentials(request.body);
    const user = await verifyCredentials(credentials.email, credentials.password);
    if (!user) throw new HttpError(401, 'Invalid email or password', 'UNAUTHENTICATED');
    response.status(200).json({ user, token: issueToken(user) });
  } catch (error) {
    next(error);
  }
});

authRouter.get('/me', authenticate, (request, response) => {
  response.status(200).json({ actor: request.actor });
});

authRouter.get('/admin', authenticate, authorize('admin'), (_request, response) => {
  response.status(200).json({ status: 'authorized' });
});

const evalActorsSchema = z.object({
  riders: z.number().int().min(0).max(1000),
  restaurants: z.number().int().min(0).max(1000),
  customers: z.number().int().min(0).max(1000),
  near: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  rider_capacity: z.number().int().min(1).max(100),
  seed: z.number().int().safe().optional()
});

export const evalActorsRouter = Router();
evalActorsRouter.post('/actors', async (request, response, next) => {
  if ((process.env.EVAL_ACTORS_ENABLED ?? env.EVAL_ACTORS_ENABLED) !== 'true') {
    next(new HttpError(404, 'Not found', 'NOT_FOUND'));
    return;
  }

  const result = evalActorsSchema.safeParse(request.body);
  if (!result.success) {
    next(result.error);
    return;
  }

  const { riders, restaurants, customers, near, rider_capacity } = result.data;
  const actorList = (prefix: string, role: 'rider' | 'restaurant' | 'customer', count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${prefix}-${index + 1}`,
      token: issueToken({ id: `${prefix}-${index + 1}`, role }),
      ...(role === 'rider' ? { capacity: rider_capacity } : {})
    }));

  const riderActors = actorList('rider', 'rider', riders);
  const restaurantActors = actorList('restaurant', 'restaurant', restaurants);
  const customerActors = actorList('customer', 'customer', customers);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (restaurantActors.length > 0) {
      await client.query(
        `INSERT INTO restaurant_locations (restaurant_id, location, latitude, longitude, updated_at)
         SELECT id, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, $2, $3, now()
         FROM unnest($1::text[]) AS id
         ON CONFLICT (restaurant_id) DO UPDATE SET
           location = EXCLUDED.location,
           latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude,
           updated_at = now()`,
        [restaurantActors.map((actor) => actor.id), near.lat, near.lng]
      );
    }
    if (riderActors.length > 0) {
      await client.query(
        `INSERT INTO rider_locations (rider_id, location, latitude, longitude, capacity, last_ping_at, updated_at)
         SELECT id, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, $2, $3, $4, now(), now()
         FROM unnest($1::text[]) AS id
         ON CONFLICT (rider_id) DO UPDATE SET
           location = EXCLUDED.location,
           latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude,
           capacity = EXCLUDED.capacity,
           last_ping_at = now(),
           updated_at = now()`,
        [riderActors.map((actor) => actor.id), near.lat, near.lng, rider_capacity]
      );
    }
    await client.query('COMMIT');
    response.status(200).json({
      riders: riderActors,
      restaurants: restaurantActors,
      customers: customerActors
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    next(error);
  } finally {
    client.release();
  }
});
