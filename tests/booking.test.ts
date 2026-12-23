import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';
import { app } from '../src/app.js';
import Booking from '../src/models/Booking.js';

// Every test request comes from one address, so the public rate limit is lifted here.
vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const everyDay = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '00:00', end: '23:45' }));

async function coach(email = 'c@example.com', name = 'Ayesha Khan') {
  const { body } = await request(app).post('/api/auth/register').send({ name, email, password: 'secret123' });
  const auth = { Authorization: `Bearer ${body.token}` };
  const { body: me } = await request(app).get('/api/coach/profile').set(auth);
  const { email: _email, ...profile } = me;
  const saved = await request(app).put('/api/coach/profile').set(auth).send({
    ...profile, payInstructions: 'JazzCash 0300 0000000', meetingLink: 'https://meet.example.com/a', windows: everyDay,
    sessionTypes: [{ title: 'Maths, one hour', minutes: 60, price: 2500 }, { title: 'First call', minutes: 30, price: 0 }]
  });
  expect(saved.status).toBe(200);
  return { auth, slug: saved.body.slug as string, hour: saved.body.sessionTypes[0]._id as string, call: saved.body.sessionTypes[1]._id as string };
}

const slots = async (slug: string, type: string): Promise<string[]> => (await request(app).get(`/api/coaches/${slug}/slots?type=${type}`)).body.slots;
const book = (slug: string, type: string, start: string, email = 'sam@example.com') =>
  request(app).post(`/api/coaches/${slug}/bookings`).send({ type, start, name: 'Sam', email });

describe('booking and paying by transfer', () => {
  it('holds the time, takes a payment reference, and confirms when the coach has the money', async () => {
    const c = await coach();
    const [start] = await slots(c.slug, c.hour);
    const { body: { token } } = await book(c.slug, c.hour, start!).expect(201);

    const held = (await request(app).get(`/api/bookings/${token}`)).body;
    expect(held).toMatchObject({ status: 'held', payInstructions: 'JazzCash 0300 0000000', meetingLink: '' });
    expect(await slots(c.slug, c.hour)).not.toContain(start);

    await request(app).post(`/api/bookings/${token}/payment`).send({ reference: 'TX 4471' }).expect(200);
    const { body: { items } } = await request(app).get('/api/coach/bookings').set(c.auth);
    expect(items[0]).toMatchObject({ status: 'sent', reference: 'TX 4471', client: { name: 'Sam' } });

    await request(app).patch(`/api/coach/bookings/${items[0]._id}`).set(c.auth).send({ action: 'confirm' }).expect(200);
    const done = (await request(app).get(`/api/bookings/${token}`)).body;
    expect(done).toMatchObject({ status: 'confirmed', payInstructions: '', meetingLink: 'https://meet.example.com/a' });
  });

  it('confirms a free session straight away', async () => {
    const c = await coach();
    const { body } = await book(c.slug, c.call, (await slots(c.slug, c.call))[0]!);
    expect((await request(app).get(`/api/bookings/${body.token}`)).body.status).toBe('confirmed');
  });

  it('never sells the same time twice, even to two people at the same moment', async () => {
    const c = await coach();
    const [start] = await slots(c.slug, c.hour);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => book(c.slug, c.hour, start!, `p${i}@example.com`)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
    // A shorter session inside the same hour is refused too.
    expect(await slots(c.slug, c.call)).not.toContain(start);
    expect((await book(c.slug, c.call, start!)).status).toBe(409);
  });

  it('frees the time when an unpaid hold runs out, but not once the client says they paid', async () => {
    const c = await coach();
    const [first, second] = await slots(c.slug, c.hour);
    const a = await book(c.slug, c.hour, first!);
    const b = await book(c.slug, c.hour, second!);
    await request(app).post(`/api/bookings/${b.body.token}/payment`).send({ reference: 'TX 1' + '23' });
    await Booking.updateOne({ token: a.body.token }, { holdUntil: new Date(Date.now() - 1000) });
    const open = await slots(c.slug, c.hour);
    expect(open).toContain(first);
    expect(open).not.toContain(second);
    expect((await request(app).get(`/api/bookings/${a.body.token}`)).body.status).toBe('expired');
    expect((await request(app).post(`/api/bookings/${a.body.token}/payment`).send({ reference: 'late' })).status).toBe(409);
  });

  it('lets a client cancel, and stops one person holding many times', async () => {
    const c = await coach();
    const times = await slots(c.slug, c.hour);
    const made = [];
    for (const t of times.slice(0, 3)) made.push(await book(c.slug, c.hour, t));
    expect((await book(c.slug, c.hour, times[3]!)).status).toBe(429);
    await request(app).post(`/api/bookings/${made[0]!.body.token}/cancel`).expect(200);
    expect(await slots(c.slug, c.hour)).toContain(times[0]);
    expect((await book(c.slug, c.hour, times[3]!)).status).toBe(201);
  });

  it('refuses times outside the opening hours', async () => {
    const c = await coach();
    const [start] = await slots(c.slug, c.hour);
    const odd = new Date(Date.parse(start!) + 7 * 60_000).toISOString();
    expect((await book(c.slug, c.hour, odd)).status).toBe(409);
  });
});

describe('privacy', () => {
  it('shows no email, payment or meeting details on the public page', async () => {
    const c = await coach();
    const text = JSON.stringify((await request(app).get(`/api/coaches/${c.slug}`)).body);
    for (const secret of ['c@example.com', 'JazzCash', 'meet.example.com', 'password']) expect(text).not.toContain(secret);
  });

  it('keeps one coach out of another coach\'s bookings', async () => {
    const a = await coach();
    const b = await coach('d@example.com', 'Bilal');
    await book(a.slug, a.hour, (await slots(a.slug, a.hour))[0]!);
    const [mine] = (await request(app).get('/api/coach/bookings').set(a.auth)).body.items;
    expect((await request(app).get('/api/coach/bookings').set(b.auth)).body.items).toEqual([]);
    expect((await request(app).patch(`/api/coach/bookings/${mine._id}`).set(b.auth).send({ note: 'x' })).status).toBe(409);
    expect((await request(app).get('/api/coach/bookings')).status).toBe(401);
  });

  it('keeps notes private to the coach', async () => {
    const c = await coach();
    const { body } = await book(c.slug, c.hour, (await slots(c.slug, c.hour))[0]!);
    const [b] = (await request(app).get('/api/coach/bookings').set(c.auth)).body.items;
    await request(app).patch(`/api/coach/bookings/${b._id}`).set(c.auth).send({ note: 'Weak on fractions' }).expect(200);
    expect(JSON.stringify((await request(app).get(`/api/bookings/${body.token}`)).body)).not.toContain('fractions');
  });
});

describe('profile', () => {
  it('gives two coaches with one name different addresses and refuses a taken one', async () => {
    const a = await coach();
    const b = await coach('d@example.com');
    expect(a.slug).toBe('ayesha-khan');
    expect(b.slug).toMatch(/^ayesha-khan-/);
    const { email: _email, ...mine } = (await request(app).get('/api/coach/profile').set(b.auth)).body;
    expect((await request(app).put('/api/coach/profile').set(b.auth).send({ ...mine, slug: a.slug })).status).toBe(409);
    expect((await request(app).put('/api/coach/profile').set(b.auth).send({ ...mine, meetingLink: 'javascript:alert(1)' })).status).toBe(400);
    expect((await request(app).put('/api/coach/profile').set(b.auth).send({ ...mine, timeZone: 'Mars/Base' })).status).toBe(400);
  });
});
