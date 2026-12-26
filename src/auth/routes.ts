import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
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

authRouter.post('/register', (request, response, next) => {
  try {
    const credentials = parseCredentials(request.body);
    const role = roleSchema.safeParse(request.body?.role);
    if (!role.success || role.data === 'admin') {
      throw new HttpError(400, 'A valid non-admin role is required', 'VALIDATION_ERROR');
    }
    const user = createUser(credentials.email, credentials.password, role.data);
    if (!user) throw new HttpError(409, 'Email is already registered', 'CONFLICT');
    response.status(201).json({ user, token: issueToken(user) });
  } catch (error) {
    next(error);
  }
});

authRouter.post('/login', (request, response, next) => {
  try {
    const credentials = parseCredentials(request.body);
    const user = verifyCredentials(credentials.email, credentials.password);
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
  rider_capacity: z.number().int().min(1).max(100)
});

export const evalActorsRouter = Router();
evalActorsRouter.post('/actors', (request, response, next) => {
  if (env.EVAL_ACTORS_ENABLED !== 'true') {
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
      role,
      token: issueToken({ id: `${prefix}-${index + 1}`, role }),
      ...(role === 'rider' ? { capacity: rider_capacity, location: near } : {})
    }));

  response.status(200).json({
    riders: actorList('rider', 'rider', riders),
    restaurants: actorList('restaurant', 'restaurant', restaurants),
    customers: actorList('customer', 'customer', customers)
  });
});
