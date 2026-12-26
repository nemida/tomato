import request from 'supertest';
import { app } from '../src/app';

describe('GET /health', () => {
  it('reports that the API is healthy', async () => {
    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('returns the consistent error format for unknown routes', async () => {
    const response = await request(app).get('/not-a-route');

    expect(response.status).toBe(404);
    expect(response.body.error).toEqual({
      code: 'NOT_FOUND',
      message: 'The requested resource was not found'
    });
  });
});
