import { app } from './app';
import { env } from './config/env';
import { logger } from './logger';

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, 'Tomato Live API listening');
});

const shutdown = (signal: string): void => {
  logger.info({ signal }, 'Shutting down API');
  server.close((error) => {
    if (error) {
      logger.error({ err: error }, 'Error while closing HTTP server');
      process.exitCode = 1;
    }
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
