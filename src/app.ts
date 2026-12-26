import express from 'express';
import swaggerUi from 'swagger-ui-express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { logger } from './logger';
import { openApiDocument } from './openapi';
import { errorHandler } from './middleware/error-handler';
import { apiRouter } from './routes/api';
import { healthRouter } from './routes/health';

export const app = express();

app.disable('x-powered-by');
app.use(helmet());
app.use(pinoHttp({ logger }));
app.use(express.json({ limit: '1mb' }));

app.use('/health', healthRouter);
app.get('/openapi.json', (_request, response) => response.json(openApiDocument));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument as unknown as object));
app.use('/api', apiRouter);

app.use((_request, response) => {
  response.status(404).json({
    error: { code: 'NOT_FOUND', message: 'The requested resource was not found' }
  });
});

app.use(errorHandler);
