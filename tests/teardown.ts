import { closeDispatchQueue } from '../src/dispatch/queue';

afterAll(async () => {
  await closeDispatchQueue();
});
