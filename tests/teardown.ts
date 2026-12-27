import { closeDispatchQueue } from '../src/dispatch/queue';
import { closeRateLimitRedis } from '../src/middleware/rate-limit';

afterAll(async () => {
  await Promise.all([closeDispatchQueue(), closeRateLimitRedis()]);
});
