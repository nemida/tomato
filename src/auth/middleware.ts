import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../middleware/error-handler';
import { verifyToken } from './tokens';
import type { Role } from './types';

declare global {
  namespace Express {
    interface Request {
      actor?: { id: string; role: Role };
    }
  }
}

export function authenticate(request: Request, _response: Response, next: NextFunction): void {
  const authorization = request.header('authorization');
  if (!authorization?.startsWith('Bearer ')) {
    next(new HttpError(401, 'Bearer token required', 'UNAUTHENTICATED'));
    return;
  }

  try {
    request.actor = verifyToken(authorization.slice('Bearer '.length));
    next();
  } catch {
    next(new HttpError(401, 'Invalid or expired bearer token', 'UNAUTHENTICATED'));
  }
}

export function authorize(...allowedRoles: Role[]) {
  return (request: Request, _response: Response, next: NextFunction): void => {
    if (!request.actor) {
      next(new HttpError(401, 'Authentication required', 'UNAUTHENTICATED'));
      return;
    }
    if (!allowedRoles.includes(request.actor.role)) {
      next(new HttpError(403, 'Insufficient permissions', 'FORBIDDEN'));
      return;
    }
    next();
  };
}
