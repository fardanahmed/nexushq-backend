import request from 'supertest';
import { it, expect, vi } from 'vitest';
import { app } from '../src/app.js';
import Booking from '../src/models/Booking.js';
import MonthlyStudent from '../src/models/MonthlyStudent.js';
import User from '../src/models/User.js';
import Visit from '../src/models/Visit.js';

vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const open = async () => {
  const { body } = await request(app).post('/api/auth/demo').expect(201);
  const auth = { Authorization: `Bearer ${body.token}` };
  return { auth, profile: (await request(app).get('/api/coach/profile').set(auth).expect(200)).body };
};

it('opens a filled test account that works like a real one and is marked as a test', async () => {
  const { auth, profile } = await open();
  expect(Date.parse(profile.demoUntil)).toBeGreaterThan(Date.now() + 23 * 3_600_000);
  const { items } = (await request(app).get('/api/coach/bookings').set(auth)).body;
  expect(items).toHaveLength(18);
  const { items: monthly } = (await request(app).get('/api/coach/monthly').set(auth)).body;
  expect(monthly.map((m: { phone: string }) => m.phone)).toEqual(['', '', '']);
  // One of them missed a lesson that the monthly fee covers.
  const missed = items.filter((b: { missed: boolean }) => b.missed);
  expect(missed).toHaveLength(1);
  expect(missed[0]).toMatchObject({ status: 'confirmed', monthly: true, price: 0 });
  expect(Date.parse(missed[0].start)).toBeLessThan(Date.now());
  expect(monthly.map((m: { name: string }) => m.name)).toContain(missed[0].client.name);

  const paid = items.find((b: { status: string }) => b.status === 'sent');
  await request(app).patch(`/api/coach/bookings/${paid._id}`).set(auth).send({ action: 'confirm' }).expect(200);

  const page = (await request(app).get(`/api/coaches/${profile.slug}`)).body;
  expect(page.demo).toBe(true);
  const start = (await request(app).get(`/api/coaches/${profile.slug}/slots?type=${page.sessionTypes[0]._id}`)).body.slots[0];
  const { body } = await request(app).post(`/api/coaches/${profile.slug}/bookings`).send({ type: page.sessionTypes[0]._id, start, name: 'Sam', email: 's@example.com' }).expect(201);
  expect((await request(app).get(`/api/bookings/${body.token}`)).body.coach.demo).toBe(true);

  // Saving the settings must not turn a test account into one that stays.
  const saved = await request(app).put('/api/coach/profile').set(auth).send({ ...profile, name: 'New name', demoUntil: null }).expect(200);
  expect(saved.body).toMatchObject({ name: 'New name', demoUntil: profile.demoUntil });
});

it('keeps test accounts apart: nobody sees or changes the booking of another one', async () => {
  const [a, b] = [await open(), await open()];
  expect(a.profile.slug).not.toBe(b.profile.slug);
  const { items } = (await request(app).get('/api/coach/bookings').set(a.auth)).body;
  await request(app).patch(`/api/coach/bookings/${items[0]._id}`).set(b.auth).send({ action: 'cancel' }).expect(409);
});

it('closes after a day, and the next one clears it away without touching real accounts', async () => {
  const real = (await request(app).post('/api/auth/register').send({ name: 'Hira Malik', email: 'h@example.com', password: 'secret123' })).body.token;
  const realSlug = (await request(app).get('/api/coach/profile').set({ Authorization: `Bearer ${real}` })).body;
  expect(realSlug.demoUntil).toBeNull();
  expect((await request(app).get(`/api/coaches/${realSlug.slug}`)).body.demo).toBe(false);
  await request(app).post(`/api/coaches/${realSlug.slug}/visits`).expect(204);

  const old = await open();
  const { _id } = (await User.findOne({ slug: old.profile.slug }))!;
  await User.updateOne({ _id }, { demoUntil: new Date(Date.now() - 1000) });
  await request(app).get('/api/coach/profile').set(old.auth).expect(401);
  await request(app).get(`/api/coaches/${old.profile.slug}`).expect(404);
  await request(app).get(`/api/bookings/${(await Booking.findOne({ coach: _id }))!.token}`).expect(404);

  await open();
  for (const kind of [Booking, MonthlyStudent, Visit]) expect(await (kind as typeof Visit).countDocuments({ coach: _id })).toBe(0);
  expect(await User.exists({ _id })).toBeNull();
  expect(await User.countDocuments()).toBe(2);
  expect(await Visit.countDocuments({ coach: (await User.findOne({ slug: realSlug.slug }))!._id })).toBe(1);
});

it('stops at two hundred open test accounts', async () => {
  const demoUntil = new Date(Date.now() + 3_600_000);
  await User.insertMany(Array.from({ length: 200 }, (_, i) => ({ email: `t${i}@example.com`, password: 'not-a-login', name: 'T', slug: `t-${i}`, demoUntil })));
  const res = await request(app).post('/api/auth/demo').expect(503);
  expect(res.body.message).toMatch(/Try again later/);
  expect(await User.countDocuments()).toBe(200);
  // Real accounts take none of the two hundred places.
  await User.updateMany({}, { $unset: { demoUntil: 1 } });
  await open();
});
