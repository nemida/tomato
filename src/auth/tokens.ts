import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import type { AuthenticatedActor, Role } from './types';

const issuer = 'tomato-live';

export function issueToken(actor: AuthenticatedActor): string {
  return jwt.sign({ role: actor.role }, env.JWT_SECRET, {
    subject: actor.id,
    issuer,
    expiresIn: 3600
  });
}

export function verifyToken(token: string): AuthenticatedActor {
  const payload = jwt.verify(token, env.JWT_SECRET, { issuer });
  if (typeof payload === 'string' || typeof payload.sub !== 'string') {
    throw new jwt.JsonWebTokenError('Invalid token payload');
  }

  const role = payload.role;
  if (role !== 'customer' && role !== 'restaurant' && role !== 'rider' && role !== 'admin') {
    throw new jwt.JsonWebTokenError('Invalid token role');
  }

  return { id: payload.sub, role: role as Role };
}
