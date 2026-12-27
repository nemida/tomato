import express from 'express';
import swaggerUi from 'swagger-ui-express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { logger } from './logger';
import { openApiDocument } from './openapi';
import { errorHandler } from './middleware/error-handler';
import { apiRouter } from './routes/api';
import { healthRouter } from './routes/health';
import { paymentsRouter } from './payments/routes';
import { rateLimit } from './middleware/rate-limit';

export const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet());
app.use(pinoHttp({ logger }));
app.use('/api/auth/login', rateLimit({ max: 10, windowMs: 60000 }));
app.use('/api/auth/register', rateLimit({ max: 10, windowMs: 60000 }));
app.use('/api', rateLimit());
app.use((request, response, next) => {
  if (request.path === '/api/payments/webhook') return next();
  express.json({ limit: '1mb' })(request, response, next);
});

app.use('/health', healthRouter);
app.use('/api/payments', express.raw({ type: 'application/json', limit: '1mb' }), paymentsRouter);
app.get('/openapi.json', (_request, response) => response.json(openApiDocument));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument as unknown as object));
app.use('/api', apiRouter);

app.use((_request, response) => {
  response.status(404).json({
    error: { code: 'NOT_FOUND', message: 'The requested resource was not found' }
  });
});

app.use(errorHandler);
