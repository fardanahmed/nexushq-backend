import request from 'supertest';
import { it, expect } from 'vitest';
import { app } from '../src/app.js';

it('limits public calls, but not the coach page the website fetches for every visitor', async () => {
  const hit = async (path: string, times: number) => {
    let last = 0;
    for (let i = 0; i < times; i++) last = (await request(app).get(path)).status;
    return last;
  };
  expect(await hit('/api/coaches/nobody', 310)).toBe(404);
  expect(await hit('/api/coaches/nobody/slots?type=x', 301)).toBe(429);
}, 30_000);

it('says what to do when there were too many tries', async () => {
  const login = () => request(app).post('/api/auth/login').set('X-Forwarded-For', '203.0.113.77').send({});
  for (let i = 0; i < 30; i++) await login();
  const res = await login();
  expect(res.status).toBe(429);
  expect(res.body.message).toMatch(/Wait 15 minutes/);
});

it('limits a signed-in account, so one cannot fill the database', async () => {
  let last = 0;
  for (let i = 0; i < 601; i++) last = (await request(app).get('/api/coach/profile').set('X-Forwarded-For', '203.0.113.78')).status;
  expect(last).toBe(429);
}, 60_000);

it('lets one visitor send only so many bookings', async () => {
  const book = () => request(app).post('/api/coaches/nobody/bookings').set('X-Forwarded-For', '203.0.113.80').send({});
  for (let i = 0; i < 30; i++) expect((await book()).status).toBe(404);
  expect((await book()).status).toBe(429);
});

it('gives one visitor only a few test accounts', async () => {
  const open = () => request(app).post('/api/auth/demo').set('X-Forwarded-For', '203.0.113.79');
  for (let i = 0; i < 5; i++) expect((await open()).status).toBe(201);
  expect((await open()).status).toBe(429);
}, 60_000);
