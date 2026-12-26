import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { logger } from './logger';
import { errorHandler } from './middleware/error-handler';
import { healthRouter } from './routes/health';

export const app = express();

app.disable('x-powered-by');
app.use(helmet());
app.use(pinoHttp({ logger }));
app.use(express.json({ limit: '1mb' }));

app.use('/health', healthRouter);
app.use('/api', express.Router());

app.use((_request, response) => {
  response.status(404).json({
    error: { code: 'NOT_FOUND', message: 'The requested resource was not found' }
  });
});

app.use(errorHandler);
