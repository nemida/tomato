import dotenv from 'dotenv';

dotenv.config();

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgres://tomato:tomato@localhost:5432/tomato';
process.env.JWT_SECRET ??= 'jest-test-secret-at-least-32-characters';
