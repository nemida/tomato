import { Router } from 'express';
import { authRouter, evalActorsRouter } from '../auth/routes';
import { ordersRouter } from '../orders/routes';
import { ridersRouter } from '../riders/routes';
import { dispatchRouter } from '../dispatch/routes';
import { trackingRouter } from '../tracking/routes';
import { supportRouter } from '../support/routes';

export const apiRouter = Router();
apiRouter.use('/auth', authRouter);
apiRouter.use('/eval', evalActorsRouter);
apiRouter.use('/orders', ordersRouter);
apiRouter.use('/riders', ridersRouter);
apiRouter.use('/riders', dispatchRouter);
apiRouter.use('/', trackingRouter);
apiRouter.use('/support', supportRouter);
