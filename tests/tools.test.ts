import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';
import { app } from '../src/app.js';
import Booking from '../src/models/Booking.js';
import User from '../src/models/User.js';
import MonthlyStudent from '../src/models/MonthlyStudent.js';
import Visit from '../src/models/Visit.js';
import { daysLater, localDate } from '../src/lib/slots.js';

vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const everyDay = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '00:00', end: '23:45' }));
const bilal = { name: 'Bilal Ahmed', phone: '0300 0000000', fee: 12000, dueDay: 5, since: '2026-11' };
const login = { email: 'c@example.com', password: 'secret123' };

async function coach(extra: object = {}) {
  const { body } = await request(app).post('/api/auth/register').send({ name: 'Ayesha Khan', ...login });
  const auth = { Authorization: `Bearer ${body.token}` };
  const { email: _email, ...profile } = (await request(app).get('/api/coach/profile').set(auth)).body;
  const saved = await request(app).put('/api/coach/profile').set(auth)
    .send({ ...profile, windows: everyDay, sessionTypes: [{ title: 'Maths', minutes: 60, price: 2500 }], ...extra });
  expect(saved.status).toBe(200);
  return { auth, slug: saved.body.slug as string, type: saved.body.sessionTypes[0]._id as string, profile: saved.body };
}
const slots = async (c: { slug: string; type: string }): Promise<string[]> => (await request(app).get(`/api/coaches/${c.slug}/slots?type=${c.type}`)).body.slots;
const items = async (auth: object) => (await request(app).get('/api/coach/bookings').set(auth)).body.items;

describe('lessons the coach writes in', () => {
  it('repeats weekly, skips a week that is taken, and says which one', async () => {
    const c = await coach();
    const start = (await slots(c)).find((s) => Date.parse(s) < Date.now() + 5 * 86_400_000)!;
    const second = new Date(Date.parse(start) + 7 * 86_400_000).toISOString();
    await request(app).post(`/api/coaches/${c.slug}/bookings`).send({ type: c.type, start: second, name: 'Sam', email: 's@example.com' }).expect(201);
    const { body } = await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start, weeks: 4, paid: true, name: 'Hira' }).expect(201);
    expect(body).toEqual({ made: 3, taken: [second] });
    expect(await slots(c)).not.toContain(start);
    await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start, paid: true, name: 'Omar' }).expect(409);
  });

  it('counts the weeks on the clock of a student abroad when asked to', async () => {
    const c = await coach();
    const clock = (timeZone: string, at: string) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(at));
    const add = async (start: string, zone?: string) => {
      const { body } = await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start, weeks: 12, paid: true, name: 'Hira', zone }).expect(201);
      expect(body).toEqual({ made: 12, taken: [] });
      const lessons = (await items(c.auth)).map((b: { start: string }) => b.start).sort();
      await Booking.deleteMany({});
      return { london: lessons.map((s: string) => clock('Europe/London', s)), karachi: lessons.map((s: string) => clock('Asia/Karachi', s)) };
    };
    const weeks = (before: string, after: string) => [...Array(4).fill(before), ...Array(8).fill(after)];
    // The clocks in London change on 28 March 2027, those in Karachi never do.
    expect(await add('2027-03-01T17:00:00.000Z', 'Europe/London')).toEqual({ london: weeks('17:00', '17:00'), karachi: weeks('22:00', '21:00') });
    expect(await add('2027-03-01T17:00:00.000Z')).toEqual({ london: weeks('17:00', '18:00'), karachi: weeks('22:00', '22:00') });
    await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start: '2027-03-01T17:00:00.000Z', paid: true, name: 'Hira', zone: 'Europe/Lahore' }).expect(400);
  });

  it('never moves the first lesson, also not in the hour that the clocks repeat', async () => {
    const c = await coach();
    // On 31 October 2027 it is 01:15 twice in London. Both are different times in Karachi.
    for (const start of ['2027-10-31T00:15:00.000Z', '2027-10-31T01:15:00.000Z']) {
      await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start, paid: true, name: 'Hira', zone: 'Europe/London' }).expect(201);
      expect((await items(c.auth)).map((b: { start: string }) => b.start)).toEqual([start]);
      await Booking.deleteMany({});
    }
  });

  describe('on several days of the week', () => {
    const DAY = 86_400_000;
    const at = (start: string, days: number) => new Date(Date.parse(start) + days * DAY).toISOString();
    const add = (c: { auth: object; type: string }, body: object) =>
      request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start: '2027-01-04T12:00:00.000Z', paid: true, name: 'Hira', ...body });
    const starts = async (auth: object) => (await items(auth)).map((b: { start: string }) => b.start).sort();

    it('makes twelve for three days over four weeks, whatever order the days come in', async () => {
      const c = await coach();
      const start = '2027-01-04T12:00:00.000Z';
      expect((await add(c, { weeks: 4, days: [4, 0, 2] }).expect(201)).body).toEqual({ made: 12, taken: [] });
      expect(await starts(c.auth)).toEqual([0, 2, 4, 7, 9, 11, 14, 16, 18, 21, 23, 25].map((d) => at(start, d)));
      const tokens = (await items(c.auth)).map((b: { token: string }) => b.token);
      expect(new Set(tokens).size).toBe(12);
    });

    it('names the ones that are taken, in the order of time', async () => {
      const c = await coach();
      const start = '2027-01-04T12:00:00.000Z';
      // Half an hour of overlap is enough.
      for (const day of [9, 2]) await add(c, { start: new Date(Date.parse(at(start, day)) + 1_800_000).toISOString() }).expect(201);
      expect((await add(c, { weeks: 2, days: [4, 2, 0] }).expect(201)).body).toEqual({ made: 4, taken: [at(start, 2), at(start, 9)] });
      const { body } = await add(c, { weeks: 2, days: [4, 2, 0] }).expect(409);
      expect(body.message).toMatch(/already have a lesson/);
      expect(await items(c.auth)).toHaveLength(6);
    });

    it('stays on the clock of the student when it changes between two of the days', async () => {
      const c = await coach();
      // Friday 26 and Monday 29 March 2027, five in the afternoon in London. The clocks change on the 28th.
      await add(c, { start: '2027-03-26T17:00:00.000Z', days: [0, 3], zone: 'Europe/London' }).expect(201);
      expect(await starts(c.auth)).toEqual(['2027-03-26T17:00:00.000Z', '2027-03-29T16:00:00.000Z']);
      // 01:30 does not exist in London on the 28th.
      const { body } = await add(c, { start: '2027-03-26T01:30:00.000Z', days: [0, 1, 2], zone: 'Europe/London' }).expect(201);
      expect(body).toEqual({ made: 2, taken: ['2027-03-28T01:30:00.000Z'] });
    });

    it('refuses days that make no sense', async () => {
      const c = await coach();
      for (const days of [[], [0, 0], [7], [-1], [1.5], ['1'], 3, [0, 1, 2, 3, 4, 5, 6, 0]]) await add(c, { days }).expect(400);
      expect(await items(c.auth)).toEqual([]);
    });

    it('fills twelve weeks in one go, and two at the same moment share the times', async () => {
      const c = await coach();
      const all = { weeks: 12, days: [0, 1, 2, 3, 4, 5, 6] };
      const two = await Promise.all([add(c, all), add(c, all)]);
      const made = two.map((r) => r.body.made ?? 0);
      expect(made[0]! + made[1]!).toBe(84);
      expect(await Booking.countDocuments()).toBe(84);
      for (const r of two) if (r.status === 201) expect(r.body.taken).toHaveLength(84 - r.body.made);
    });

    it('leaves nothing behind when the account is deleted at the same moment', async () => {
      const c = await coach();
      const save = Booking.insertMany.bind(Booking) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(Booking, 'insertMany').mockImplementationOnce((async (...args: unknown[]) => {
        await request(app).delete('/api/auth/account').set(c.auth).send({ current: 'secret123' }).expect(204);
        return save(...args);
      }) as unknown as typeof Booking.insertMany);
      await add(c, { weeks: 2, days: [0, 2] }).expect(404);
      expect(await Booking.countDocuments()).toBe(0);
    });
  });

  it('keeps an unpaid one until the coach decides, with no time limit', async () => {
    const c = await coach();
    const [start] = await slots(c);
    await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start, paid: false, name: 'Hira' }).expect(201);
    expect((await items(c.auth))[0]).toMatchObject({ status: 'held', holdUntil: null });
  });

  it('keeps the wall-clock time when summer time starts', () => {
    // London, 24 March 2027 at 17:00. The clocks go forward on 28 March.
    expect(new Date(daysLater('Europe/London', Date.parse('2027-03-24T17:00:00Z'), 7)!).toISOString()).toBe('2027-03-31T16:00:00.000Z');
  });
});

describe('moving a lesson', () => {
  it('frees the old time, takes the new one, and never lands on another lesson', async () => {
    const c = await coach();
    const [a, b, free] = await slots(c);
    for (const start of [a, b]) await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start, paid: true, name: 'Hira' }).expect(201);
    const lesson = (await items(c.auth)).find((x: { start: string }) => x.start === a);
    const move = (start: string) => request(app).patch(`/api/coach/bookings/${lesson._id}`).set(c.auth).send({ start });
    await move(b!).expect(409);
    await move(free!).expect(200);
    const open = await slots(c);
    expect(open).toContain(a);
    expect(open).not.toContain(free);
    await move('2027-01-01T10:07:00.000Z').expect(400);
  });
});

describe('days off and visits', () => {
  it('offers no times on a day off', async () => {
    const c = await coach();
    const day = localDate('Asia/Karachi', Date.parse((await slots(c))[30]!));
    const { email: _email, ...profile } = c.profile;
    await request(app).put('/api/coach/profile').set(c.auth).send({ ...profile, daysOff: [day] }).expect(200);
    expect((await slots(c)).some((s) => localDate('Asia/Karachi', Date.parse(s)) === day)).toBe(false);
  });

  it('counts page visits, also when they arrive together', async () => {
    const c = await coach();
    await request(app).post(`/api/coaches/${c.slug}/visits`).expect(204);
    await Promise.all(Array.from({ length: 5 }, () => request(app).post(`/api/coaches/${c.slug}/visits`).expect(204)));
    const { body } = await request(app).get('/api/coach/visits').set(c.auth);
    expect(body.days).toEqual([{ day: localDate('Asia/Karachi', Date.now()), count: 6 }]);
  });
});

describe('students who pay by the month', () => {
  const add = async (auth: object) => (await request(app).post('/api/coach/monthly').set(auth).send(bilal).expect(201)).body;
  const patch = (auth: object, id: string, body: object) => request(app).patch(`/api/coach/monthly/${id}`).set(auth).send(body);

  it('marks a month once, also when the button is pressed on two phones, and can undo it', async () => {
    const { auth } = await coach();
    const s = await add(auth);
    await Promise.all(Array.from({ length: 5 }, () => patch(auth, s._id, { month: '2026-12', paid: true }).expect(200)));
    const read = async () => (await request(app).get('/api/coach/monthly').set(auth)).body.items[0].paid;
    expect(await read()).toEqual([{ month: '2026-12', amount: 12000 }]);
    await patch(auth, s._id, { month: '2026-12', paid: false }).expect(200);
    expect(await read()).toEqual([]);
  });

  it('keeps what was paid when the fee goes up', async () => {
    const { auth } = await coach();
    const s = await add(auth);
    await patch(auth, s._id, { month: '2026-11', paid: true });
    await patch(auth, s._id, { name: 'Bilal', phone: '', fee: 15000, dueDay: 10 }).expect(200);
    const { body } = await patch(auth, s._id, { month: '2026-12', paid: true });
    expect(body.paid).toEqual([{ month: '2026-11', amount: 12000 }, { month: '2026-12', amount: 15000 }]);
  });

  it('keeps a student abroad in their own currency, next to one in the currency of the coach', async () => {
    const { auth } = await coach();
    const post = (extra: object) => request(app).post('/api/coach/monthly').set(auth).send({ ...bilal, ...extra });
    const { body: hira } = await post({ name: 'Hira', fee: 60, currency: 'GBP' }).expect(201);
    await post({}).expect(201);
    const { body } = await request(app).get('/api/coach/monthly').set(auth);
    expect(body.items.map((s: { name: string; currency: string }) => [s.name, s.currency])).toEqual([['Bilal Ahmed', 'PKR'], ['Hira', 'GBP']]);
    for (const currency of ['gbp', 'POUND', '', null]) await post({ currency }).expect(400);
    // Paid months are amounts only, so a new currency would rename old payments.
    await patch(auth, hira._id, { name: 'Hira', phone: '', fee: 60, dueDay: 5, currency: 'USD' }).expect(400);
  });

  it('refuses bad input and months before the start', async () => {
    const { auth } = await coach();
    const s = await add(auth);
    await patch(auth, s._id, { month: '2026-10', paid: true }).expect(400);
    await patch(auth, s._id, { month: '2026-13', paid: true }).expect(400);
    await patch(auth, s._id, { month: '2026-12', paid: true, fee: 1 }).expect(400);
    await request(app).post('/api/coach/monthly').set(auth).send({ ...bilal, dueDay: 31 }).expect(400);
    await request(app).post('/api/coach/monthly').set(auth).send({ ...bilal, fee: 0 }).expect(400);
  });

  it("never shows or changes another coach's student", async () => {
    const { auth } = await coach();
    const s = await add(auth);
    const { body } = await request(app).post('/api/auth/register').send({ name: 'Omar', email: 'o@example.com', password: 'secret123' });
    const other = { Authorization: `Bearer ${body.token}` };
    expect((await request(app).get('/api/coach/monthly').set(other)).body.items).toEqual([]);
    await patch(other, s._id, { month: '2026-12', paid: true }).expect(409);
    await patch(other, s._id, { ended: true }).expect(409);
    await request(app).get('/api/coach/monthly').expect(401);
  });

  it('stops a student and keeps the payments', async () => {
    const { auth } = await coach();
    const s = await add(auth);
    await patch(auth, s._id, { month: '2026-12', paid: true });
    expect((await patch(auth, s._id, { ended: true }).expect(200)).body).toMatchObject({ ended: true, paid: [{ month: '2026-12', amount: 12000 }] });
    await patch(auth, s._id, { month: '2026-12', paid: false }).expect(409);
  });

  it('adds lessons that the fee covers, with no price of their own', async () => {
    const c = await coach();
    await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start: (await slots(c))[0], paid: false, monthly: true, name: 'Bilal' }).expect(201);
    const [lesson] = await items(c.auth);
    expect(lesson).toMatchObject({ status: 'confirmed', price: 0, monthly: true });
    expect((await request(app).get(`/api/bookings/${lesson.token}`)).body).toMatchObject({ price: 0, monthly: true });
  });
});

describe('the account', () => {
  it('changes the password, and signs older sessions out', async () => {
    const c = await coach();
    await request(app).put('/api/auth/password').set(c.auth).send({ current: 'wrong-one', next: 'another-secret' }).expect(403);
    await new Promise((r) => setTimeout(r, 1100)); // sign-in times are kept in whole seconds
    const { body } = await request(app).put('/api/auth/password').set(c.auth).send({ current: login.password, next: 'another-secret' }).expect(200);
    await request(app).get('/api/coach/profile').set(c.auth).expect(401);
    await request(app).get('/api/coach/profile').set({ Authorization: `Bearer ${body.token}` }).expect(200);
    await request(app).post('/api/auth/login').send(login).expect(401);
    await request(app).post('/api/auth/login').send({ ...login, password: 'another-secret' }).expect(200);
  });

  it('deletes everything that belongs to the coach, only with the password', async () => {
    const c = await coach();
    await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.type, start: (await slots(c))[0], paid: true, name: 'Hira' }).expect(201);
    await request(app).post(`/api/coaches/${c.slug}/visits`);
    await request(app).post('/api/coach/monthly').set(c.auth).send(bilal).expect(201);
    await request(app).delete('/api/auth/account').set(c.auth).send({ current: 'wrong-one' }).expect(403);
    expect(await User.countDocuments()).toBe(1);
    await request(app).delete('/api/auth/account').set(c.auth).send({ current: login.password }).expect(204);
    expect([await User.countDocuments(), await Booking.countDocuments(), await Visit.countDocuments(), await MonthlyStudent.countDocuments()]).toEqual([0, 0, 0, 0]);
    await request(app).get('/api/coach/profile').set(c.auth).expect(401);
  });
});
