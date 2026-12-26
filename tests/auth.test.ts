import request from 'supertest';
import { app } from '../src/app';
import { clearUsersForTests } from '../src/auth/store';

describe('authentication and roles', () => {
  beforeEach(() => clearUsersForTests());

  it('registers and logs in with a role-bound JWT', async () => {
    const registration = await request(app).post('/api/auth/register').send({
      email: 'customer@example.com',
      password: 'safe-password-123',
      role: 'customer'
    });
    expect(registration.status).toBe(201);
    expect(registration.body.user.role).toBe('customer');

    const login = await request(app).post('/api/auth/login').send({
      email: 'customer@example.com',
      password: 'safe-password-123'
    });
    expect(login.status).toBe(200);
    expect(login.body.token).toEqual(expect.any(String));

    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.actor).toMatchObject({ id: registration.body.user.id, role: 'customer' });
  });

  it('rejects invalid input and duplicate registration', async () => {
    const invalid = await request(app).post('/api/auth/register').send({
      email: 'not-an-email', password: 'short', role: 'customer'
    });
    expect(invalid.status).toBe(400);

    const payload = { email: 'same@example.com', password: 'safe-password-123', role: 'rider' };
    expect((await request(app).post('/api/auth/register').send(payload)).status).toBe(201);
    expect((await request(app).post('/api/auth/register').send(payload)).status).toBe(409);
  });

  it('requires authentication and enforces admin authorization', async () => {
    expect((await request(app).get('/api/auth/me')).status).toBe(401);

    const registered = await request(app).post('/api/auth/register').send({
      email: 'rider@example.com', password: 'safe-password-123', role: 'rider'
    });
    const forbidden = await request(app)
      .get('/api/auth/admin')
      .set('Authorization', `Bearer ${registered.body.token}`);
    expect(forbidden.status).toBe(403);
  });

  it('serves OpenAPI docs and hides evaluation hook by default', async () => {
    expect((await request(app).get('/openapi.json')).status).toBe(200);
    expect((await request(app).get('/docs')).status).toBe(301);
    expect((await request(app).post('/api/eval/actors').send({})).status).toBe(404);
  });
});
