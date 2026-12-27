import dotenv from 'dotenv';

dotenv.config();

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgres://tomato:tomato@localhost:5433/tomato';
process.env.JWT_SECRET = 'jest-test-secret-at-least-32-characters';
process.env.PAYMENT_WEBHOOK_SECRET = 'local-webhook-secret-change-this-32chars';
