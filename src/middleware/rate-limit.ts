import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import Redis from 'ioredis';
import { env } from '../config/env';
import { logger } from '../logger';

let redisInstance: Redis | undefined;

function getRateLimitRedis(): Redis {
  if (!redisInstance) {
    redisInstance = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  }
  return redisInstance;
}

export async function closeRateLimitRedis(): Promise<void> {
  if (!redisInstance) return;
  const instance = redisInstance;
  redisInstance = undefined;
  await instance.quit();
}

interface RateLimitOptions {
  max?: number;
  windowMs?: number;
}

export function rateLimit(options: RateLimitOptions = {}) {
  const max = options.max ?? env.RATE_LIMIT_MAX;
  const windowMs = options.windowMs ?? env.RATE_LIMIT_WINDOW_MS;
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    if (env.NODE_ENV === 'test') {
      next();
      return;
    }
    try {
      const identity = request.actor?.id ?? request.ip;
      const route = request.route?.path ?? request.path;
      const key = `rl:${createHash('sha256').update(`${identity}:${request.baseUrl}:${route}`).digest('hex')}`;
      const count = await getRateLimitRedis().eval(
        `local count = redis.call('INCR', KEYS[1])
         if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
         return count`,
        1,
        key,
        String(windowMs)
      ) as number;
      response.setHeader('RateLimit-Limit', String(max));
      response.setHeader('RateLimit-Remaining', String(Math.max(0, max - count)));
      if (count > max) {
        response.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } });
        return;
      }
      next();
    } catch (error) {
      logger.error({ err: error }, 'Rate limiter unavailable; failing open');
      next();
    }
  };
}
