import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { app } from '../src/app.js';

describe('health', () => {
  it('returns 200', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('success');
  });

  it('lets no shared cache keep an answer, and saves sending the same one twice', async () => {
    const first = await request(app).get('/api/coaches/nobody');
    expect(first.headers['cache-control']).toBe('private, no-cache');
    const broken = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"email":').expect(400);
    expect(broken.headers['cache-control']).toBe('private, no-cache');
    const { token } = (await request(app).post('/api/auth/register').send({ name: 'Una', email: 'una@example.com', password: 'secret123' })).body;
    const list = () => request(app).get('/api/coach/bookings').set('Authorization', `Bearer ${token}`);
    await list().set('If-None-Match', (await list()).headers.etag!).expect(304);
  });
});

describe('contact', () => {
  it('rejects invalid input with 400', async () => {
    const res = await request(app).post('/api/contact').send({ name: 'A', email: 'not-an-email' });
    expect(res.status).toBe(400);
  });

  it('stores a valid message and returns 201', async () => {
    const res = await request(app)
      .post('/api/contact')
      .send({ name: 'A', email: 'a@example.com', subject: 'Hi', message: 'Hello' });
    expect(res.status).toBe(201);
    expect(res.body.message).toBeTruthy();
  });
});

describe('auth', () => {
  const creds = { name: 'Una Coach', email: 'u@example.com', password: 'secret123' };

  it('registers, logs in and returns the user on /me', async () => {
    const reg = await request(app).post('/api/auth/register').send(creds);
    expect(reg.status).toBe(201);
    const login = await request(app).post('/api/auth/login').send(creds);
    expect(login.status).toBe(200);
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(creds.email);
    expect(me.body.id).toBeTruthy();
  });

  it('lets people with one name sign up at the same moment, but not with one email', async () => {
    const send = (email: string) => request(app).post('/api/auth/register').send({ ...creds, email });
    const names = await Promise.all(['a@example.com', 'b@example.com', 'c@example.com'].map(send));
    expect(names.map((r) => r.status)).toEqual([201, 201, 201]);
    const same = await Promise.all(['d@example.com', 'd@example.com'].map(send));
    expect(same.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('rejects a wrong password with 401', async () => {
    await request(app).post('/api/auth/register').send(creds);
    const res = await request(app).post('/api/auth/login').send({ ...creds, password: 'wrong-pass' });
    expect(res.status).toBe(401);
  });

  it('rejects /me without a token with 401', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
  });
});
