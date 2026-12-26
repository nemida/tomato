import { Router } from 'express';
import { authRouter, evalActorsRouter } from '../auth/routes';
import { ordersRouter } from '../orders/routes';

export const apiRouter = Router();
apiRouter.use('/auth', authRouter);
apiRouter.use('/eval', evalActorsRouter);
apiRouter.use('/orders', ordersRouter);
