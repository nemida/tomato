import { env } from './env';

describe('environment configuration', () => {
  it('provides local defaults with expected types', () => {
    expect(env.PORT).toEqual(expect.any(Number));
    expect(env.DATABASE_URL).toMatch(/^postgres:\/\//);
    expect(env.REDIS_URL).toMatch(/^redis:\/\//);
  });
});
