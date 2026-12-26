import { Router } from 'express';
import { authRouter, evalActorsRouter } from '../auth/routes';

export const apiRouter = Router();
apiRouter.use('/auth', authRouter);
apiRouter.use('/eval', evalActorsRouter);
