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

it('stops guessing at the code of one account from many addresses, and leaves the owner the normal way in', async () => {
  const post = (path: string, body: object, n: number) => request(app).post(`/api/auth/${path}`).set('X-Forwarded-For', `198.51.100.${n}`).send(body);
  const email = 'c@example.com';
  const { body } = await post('register', { name: 'Ayesha', email, password: 'secret123' }, 1).expect(201);
  const guess = (n: number, who = email) => post('recover', { email: who, code: 'K7QP-M42X-9TRD-HW3E', password: 'brand new 1' }, n);
  for (let n = 2; n < 12; n++) await guess(n, n % 2 ? email : 'C@Example.com').expect(401);
  expect((await guess(12).expect(429)).body.message).toMatch(/Wait 15 minutes/);
  await guess(12, 'other@example.com').expect(401);
  await post('login', { email, password: 'secret123' }, 13).expect(200);
  await request(app).post('/api/auth/recovery').set('Authorization', `Bearer ${body.token}`).send({ current: 'secret123' }).expect(200);
});

it('counts only the wrong codes', async () => {
  const send = (path: string, body: object, n: number) => request(app).post(`/api/auth/${path}`).set('X-Forwarded-For', `192.0.2.${n}`).send(body);
  const email = 'right@example.com';
  let { recovery: code } = (await send('register', { name: 'Ayesha', email, password: 'secret123' }, 1).expect(201)).body;
  for (let n = 2; n < 14; n++) code = (await send('recover', { email, code, password: 'brand new 1' }, n).expect(200)).body.recovery;
}, 30_000);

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
