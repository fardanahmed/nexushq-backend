import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';
import { app } from '../src/app.js';
import Booking from '../src/models/Booking.js';
import Visit from '../src/models/Visit.js';
import { localDate } from '../src/lib/slots.js';

// Every test request comes from one address, so the public rate limit is lifted here.
vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const HOUR = 3_600_000;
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
    expect((await request(app).get(`/api/bookings/${token}`)).body).toMatchObject({ status: 'sent', holdUntil: null });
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

  it('gives the same booking back when its page sends the same number again, and shows it to nobody else', async () => {
    const c = await coach();
    const [start, , , , later] = await slots(c.slug, c.hour);
    const number = randomUUID();
    const send = (slug: string, type: string, more = {}) => request(app).post(`/api/coaches/${slug}/bookings`)
      .send({ type, start, request: number, name: 'Sam', email: 'sam@example.com', ...more });
    const list = async () => (await request(app).get('/api/coach/bookings').set(c.auth)).body.items;

    // Together or later, it is one booking with one link.
    const sent = await Promise.all(Array.from({ length: 5 }, () => send(c.slug, c.hour)));
    expect(sent.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    const { token } = sent[0]!.body;
    expect(new Set(sent.map((r) => r.body.token))).toEqual(new Set([token]));
    const [mine] = await list();

    // The tutor moved it, so the old time is free. That books no second one.
    await request(app).patch(`/api/coach/bookings/${mine._id}`).set(c.auth).send({ start: later }).expect(200);
    expect((await send(c.slug, c.hour).expect(200)).body).toEqual({ token });
    await request(app).post(`/api/bookings/${token}/cancel`).expect(200);
    expect((await send(c.slug, c.hour).expect(200)).body).toEqual({ token });
    expect(await list()).toHaveLength(1);

    // The number alone is not enough, a guessable one is refused, and no answer has it in it.
    for (const other of [{ email: 'eve@example.com' }, { phone: '0300 1234567' }, { email: '', phone: '0300 1234567' }]) {
      expect((await send(c.slug, c.hour, other).expect(409)).body).toEqual({ message: 'That time has just been taken. Pick another one.' });
    }
    await send(c.slug, c.hour, { request: '1' }).expect(400);
    await send(c.slug, c.hour, { request: '00000000-0000-0000-0000-000000000000' }).expect(400);
    expect(JSON.stringify([await list(), (await request(app).get(`/api/bookings/${token}`)).body])).not.toContain(number);

    // At another tutor it is another booking.
    const d = await coach('d@example.com', 'Dana');
    expect((await send(d.slug, d.hour).expect(201)).body.token).not.toBe(token);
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

  it('offers nothing in the next two hours, and nothing where a lesson from before still runs', async () => {
    const c = await coach();
    const [start] = await slots(c.slug, c.hour);
    expect(Date.parse(start!)).toBeGreaterThanOrEqual(Date.now() + 2 * HOUR);
    const { token } = (await book(c.slug, c.hour, start!).expect(201)).body;
    // As if it had begun a moment ago and took three hours.
    await Booking.updateOne({ token }, { start: new Date(Date.now() - 60_000), status: 'confirmed' });
    expect(await slots(c.slug, c.hour)).not.toContain(start);
  });

  it('holds an unpaid lesson until it starts at the latest', async () => {
    const c = await coach();
    const [start] = await slots(c.slug, c.hour);
    const { token } = (await book(c.slug, c.hour, start!).expect(201)).body;
    expect((await request(app).get(`/api/bookings/${token}`)).body.holdUntil).toBe(start);
  });

  it('lets nobody cancel a lesson that has begun, and does not count it as waiting', async () => {
    const c = await coach();
    const times = await slots(c.slug, c.hour);
    const made = [];
    for (const t of times.slice(0, 3)) made.push((await book(c.slug, c.hour, t).expect(201)).body.token);
    await Booking.updateOne({ token: made[0] }, { start: new Date(Date.now() - 60_000), holdUntil: null });
    await request(app).post(`/api/bookings/${made[0]}/cancel`).expect(409);
    await book(c.slug, c.hour, times[3]!).expect(201);
  });

  it('confirms only what waits for it', async () => {
    const c = await coach();
    const { token } = (await book(c.slug, c.hour, (await slots(c.slug, c.hour))[0]!).expect(201)).body;
    const { id } = (await Booking.findOne({ token }))!;
    await request(app).post(`/api/bookings/${token}/cancel`).expect(200);
    await request(app).patch(`/api/coach/bookings/${id}`).set(c.auth).send({ action: 'confirm' }).expect(409);
    expect((await request(app).get(`/api/bookings/${token}`)).body.status).toBe('cancelled');
  });

  it('gives the tutor a time whose hold has run out', async () => {
    const c = await coach();
    const [start] = await slots(c.slug, c.hour);
    const { token } = (await book(c.slug, c.hour, start!).expect(201)).body;
    await Booking.updateOne({ token }, { holdUntil: new Date(Date.now() - 1000) });
    await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.hour, start, paid: true, name: 'Hira' }).expect(201);
  });
});

describe('money to give back', () => {
  const setUp = async () => {
    const c = await coach();
    const times = await slots(c.slug, c.hour);
    const read = async (id: string) => (await request(app).get('/api/coach/bookings').set(c.auth)).body.items.find((b: { _id: string }) => b._id === id);
    const act = (id: string, action: string) => request(app).patch(`/api/coach/bookings/${id}`).set(c.auth).send({ action });
    const make = async (n: number, type = c.hour) => {
      const { token } = (await book(c.slug, type, times[n]!, `p${n}@example.com`).expect(201)).body;
      return { token, id: (await Booking.findOne({ token }))!.id as string };
    };
    const pay = (token: string) => request(app).post(`/api/bookings/${token}/payment`).send({ reference: 'TX 1' }).expect(200);
    const cancel = (token: string) => request(app).post(`/api/bookings/${token}/cancel`);
    return { c, read, act, make, pay, cancel };
  };

  it('is noted when a paid lesson is cancelled, by either side, and not when nothing was paid', async () => {
    const { c, read, act, make, pay, cancel } = await setUp();
    const [held, sent, confirmed, byTutor, free] = [await make(0), await make(1), await make(2), await make(3), await make(4, c.call)];
    for (const b of [sent, confirmed, byTutor]) await pay(b.token);
    for (const b of [confirmed, byTutor]) await act(b.id, 'confirm').expect(200);
    expect((await read(confirmed.id)).owed).toBe(false);
    for (const b of [held, sent, confirmed, free]) await cancel(b.token).expect(200);
    await act(byTutor.id, 'cancel').expect(200);
    const owed = [];
    for (const b of [held, sent, confirmed, byTutor, free]) owed.push((await read(b.id)).owed);
    expect(owed).toEqual([false, true, true, true, false]);
  });

  it('is not lost when a cancel and a confirm arrive together', async () => {
    const { read, act, make, pay, cancel } = await setUp();
    for (let n = 0; n < 6; n++) {
      const b = await make(n);
      await pay(b.token);
      await Promise.all([act(b.id, 'confirm'), cancel(b.token)]);
      expect(await read(b.id)).toMatchObject({ status: 'cancelled', owed: true });
    }
  });

  it('is settled once, by the tutor it belongs to, and changes nothing else', async () => {
    const { read, act, make, pay, cancel } = await setUp();
    const b = await make(0);
    await act(b.id, 'settled').expect(409);
    await pay(b.token);
    await cancel(b.token).expect(200);
    const before = await read(b.id);
    const other = await coach('d@example.com', 'Bilal');
    await request(app).patch(`/api/coach/bookings/${b.id}`).set(other.auth).send({ action: 'settled' }).expect(409);
    await act(b.id, 'settled').expect(200);
    expect(await read(b.id)).toEqual({ ...before, owed: false });
    expect((await act(b.id, 'settled').expect(409)).body.message).toMatch(/has changed/);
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

describe('visits', () => {
  it('are shown for the last month', async () => {
    const c = await coach();
    const { coach: id } = (await Booking.findOne({ token: (await book(c.slug, c.call, (await slots(c.slug, c.call))[0]!)).body.token }))!;
    const day = (ago: number) => localDate('UTC', Date.now() - ago * 24 * HOUR);
    await Visit.insertMany([30, 33].map((ago) => ({ coach: id, day: day(ago), count: 2 })));
    expect((await request(app).get('/api/coach/visits').set(c.auth)).body.days).toEqual([{ day: day(30), count: 2 }]);
  });
});

describe('profile', () => {
  it('gives every name an address that can be read and typed', async () => {
    const slug = async (name: string) => (await coach(`${Math.random()}@example.com`, name)).slug;
    expect(await slug('Jürgen Müller')).toBe('jurgen-muller');
    expect(await slug('Al')).toMatch(/^al-[0-9a-f]{6}$/);
    expect(await slug('عائشہ خان')).toBe('coach');
    expect(await slug('بلال')).toMatch(/^coach-[0-9a-f]{6}$/);
    await request(app).get('/api/coaches/Jurgen-Muller').expect(200);
  });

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
