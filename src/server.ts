import { createServer } from 'node:http';
import { app } from './app';
import { env } from './config/env';
import { logger } from './logger';
import { closePool } from './db/pool';
import { closeDispatchWorker } from './dispatch/worker';
import { closeRateLimitRedis } from './middleware/rate-limit';
import { createTrackingSocket } from './tracking/socket';
import { startTrackingEventListener, stopTrackingEventListener } from './tracking/events';

const httpServer = createServer(app);
const socketServer = createTrackingSocket(httpServer);

void startTrackingEventListener().catch((error: unknown) => {
  logger.error({ err: error }, 'Unable to start PostgreSQL tracking event listener');
});

httpServer.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, 'Tomato Live API listening');
});

const shutdown = (signal: string): void => {
  logger.info({ signal }, 'Shutting down API');
  httpServer.close((error) => {
    if (error) {
      logger.error({ err: error }, 'Error while closing HTTP server');
      process.exitCode = 1;
    }
  });
  void Promise.all([closeDispatchWorker(), closeRateLimitRedis(), stopTrackingEventListener(), socketServer.close(), closePool()])
    .catch((error: unknown) => logger.error({ err: error }, 'Error while closing API services'));
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
