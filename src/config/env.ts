import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url().default('postgres://tomato:tomato@localhost:5433/tomato'),
  REDIS_URL: z.string().url().default('redis://localhost:6379'),
  DISPATCH_RADIUS_METERS: z.coerce.number().positive().default(5000),
  DISPATCH_OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(30),
  RIDER_CAPACITY_DEFAULT: z.coerce.number().int().positive().default(1),
  JWT_SECRET: z.string().min(32).default('development-only-secret-change-me-32chars'),
  EVAL_ACTORS_ENABLED: z.enum(['true', 'false']).default('false'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  PAYMENT_WEBHOOK_SECRET: z.string().min(16).default('local-webhook-secret-change-this-32chars'),
  SUPPORT_AI_API_KEY: z.string().optional(),
  SUPPORT_AI_MODEL: z.string().default('gpt-4o-mini')
});

const result = envSchema.safeParse(process.env);
if (!result.success) {
  console.error('Invalid environment configuration:', result.error.flatten().fieldErrors);
  throw new Error('Invalid environment configuration');
}

export const env = result.data;
