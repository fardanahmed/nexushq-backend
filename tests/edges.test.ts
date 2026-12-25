import mongoose from 'mongoose';
import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';
import { app } from '../src/app.js';
import Booking from '../src/models/Booking.js';
import MonthlyStudent from '../src/models/MonthlyStudent.js';
import User from '../src/models/User.js';
import { ticks } from '../src/lib/slots.js';

vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const everyDay = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '00:00', end: '23:45' }));

async function coach(name = 'Ayesha Khan', extra: object = {}) {
  const { body } = await request(app).post('/api/auth/register').send({ name, email: 'c@example.com', password: 'secret123' });
  const auth = { Authorization: `Bearer ${body.token}` };
  const { email: _email, ...before } = (await request(app).get('/api/coach/profile').set(auth)).body;
  const { body: profile } = await request(app).put('/api/coach/profile').set(auth)
    .send({ ...before, windows: everyDay, sessionTypes: [{ title: 'Maths', minutes: 60, price: 2500 }, { title: 'First call', minutes: 30, price: 0 }], ...extra }).expect(200);
  const { email: _again, ...settings } = profile;
  return { auth, id: (await User.findOne({ slug: profile.slug }))!.id as string, given: before.slug as string, slug: profile.slug as string, settings, hour: profile.sessionTypes[0]._id as string, call: profile.sessionTypes[1]._id as string };
}
type C = Awaited<ReturnType<typeof coach>>;
const slots = async (c: C, type = c.hour): Promise<string[]> => (await request(app).get(`/api/coaches/${c.slug}/slots?type=${type}`)).body.slots;
const book = (c: C, start: string, email = 'sam@example.com', type = c.hour) =>
  request(app).post(`/api/coaches/${c.slug}/bookings`).send({ type, start, name: 'Sam', email });
const lesson = (coachId: string, start: number, extra: object = {}) => ({
  coach: coachId, token: `t${start}`, title: 'Maths', minutes: 60, price: 2500, currency: 'PKR', start: new Date(start), ticks: ticks(start, 60),
  status: 'confirmed', client: { name: 'Hira', email: 'hira@example.com' }, ...extra
});

describe('what a refused form says', () => {
  it('is a plain sentence where we wrote it, and names the field where the library did', async () => {
    const c = await coach();
    const says = async (change: object) => (await request(app).put('/api/coach/profile').set(c.auth).send({ ...c.settings, ...change }).expect(400)).body.message;
    expect(await says({ meetingLink: 'zoom.us/j/1' })).toBe('The meeting link has to start with https://');
    expect(await says({ slug: 'Ayesha Khan' })).toBe('Use small letters, numbers and dashes for the page address.');
    expect(await says({ windows: [{ day: 1, start: '17:00', end: '09:00' }] })).toBe('Your hours have to end after they start.');
    expect(await says({ holdHours: 'x', name: 5 })).toBe('name: Invalid input: expected string, received number. holdHours: Invalid input: expected number, received string.');
  });
});

describe('a phone number as people write it', () => {
  // An Urdu and an Arabic keyboard, dots, a long dash, and a copy from the contacts of a phone with its invisible marks and no-break spaces.
  const ways: [string, string][] = [
    ['\u06F0\u06F3\u06F0\u06F0 \u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7', '0300 1234567'], ['\u0660\u0663\u0660\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667', '03001234567'],
    ['0300.123.4567', '0300 123 4567'], ['0300\u20131234567', '0300-1234567'], ['\u202A+92\u00A0300\u00A01234567\u202C', '+92 300 1234567']
  ];

  it('is taken from a student, kept in plain digits, and counted as the same number', async () => {
    const c = await coach();
    const times = await slots(c);
    const by = (i: number, phone: string) => request(app).post(`/api/coaches/${c.slug}/bookings`).send({ type: c.hour, start: times[i], name: 'Sam', phone });
    for (const [i, [phone]] of ways.slice(0, 3).entries()) await by(i, phone).expect(201);
    // All of them are one person, who holds three lessons now.
    await by(3, ways[4]![0]).expect(429);
    const { items } = (await request(app).get('/api/coach/bookings').set(c.auth)).body;
    expect(items.map((b: { client: { phone: string } }) => b.client.phone).sort()).toEqual(ways.slice(0, 3).map(([, plain]) => plain).sort());
    for (const phone of ['0300-CALLME1', '0300 1234567 x2', '\u0967\u0968']) expect((await by(5, phone).expect(400)).body.message).toMatch(/^Use numbers only\./);
  });

  it('is taken from the tutor too, for a lesson and for a monthly student', async () => {
    const c = await coach();
    const times = await slots(c);
    for (const [i, [phone, plain]] of ways.entries()) {
      await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.hour, start: times[i], paid: true, name: `S${i}`, phone }).expect(201);
      expect((await Booking.findOne({ 'client.name': `S${i}` }))!.client!.phone).toBe(plain);
      const { body } = await request(app).post('/api/coach/monthly').set(c.auth).send({ name: `M${i}`, phone, fee: 9000, dueDay: 5, since: '2026-12' }).expect(201);
      await request(app).patch(`/api/coach/monthly/${body._id}`).set(c.auth).send({ name: `M${i}`, phone, fee: 9000, dueDay: 5 }).expect(200);
      expect((await MonthlyStudent.findById(body._id))!.phone).toBe(plain);
    }
  });
});

describe('a student with only a WhatsApp number', () => {
  const by = (c: C, start: string, contact: object, type = c.hour) =>
    request(app).post(`/api/coaches/${c.slug}/bookings`).send({ type, start, name: 'Sam', ...contact });

  it('can book, and the tutor sees the number as it was typed', async () => {
    const c = await coach();
    const { body } = await by(c, (await slots(c))[0]!, { phone: '0300 1234567' }).expect(201);
    const [item] = (await request(app).get('/api/coach/bookings').set(c.auth)).body.items;
    expect(item.client).toEqual({ name: 'Sam', email: '', phone: '0300 1234567' });
    expect((await request(app).get(`/api/bookings/${body.token}`)).body.client).toEqual({ name: 'Sam' });
  });

  it('needs one way to be reached', async () => {
    const c = await coach();
    const [start] = await slots(c);
    const says = async (contact: object) => (await by(c, start!, contact).expect(400)).body.message;
    for (const none of [{}, { email: '', phone: '' }, { phone: '  ' }]) expect(await says(none)).toBe('Add a WhatsApp number or an email, so your tutor can reach you.');
    for (const phone of ['0300 123', '+', '(- )', '00 12345678', '1234567890123456']) expect(await says({ phone })).toBe('Use the whole WhatsApp number, 10 to 15 digits.');
    expect(await says({ email: 'sam@', phone: '0300 1234567' })).toBe('This is not a whole email address.');
    await by(c, start!, { email: 'sam@example.com', phone: '0300 123' }).expect(201);
  });

  it('gets three unpaid bookings for one number, however it is written, or one email', async () => {
    const c = await coach();
    const times = await slots(c);
    await by(c, times[0]!, { phone: '0300 1234567' }).expect(201);
    await by(c, times[1]!, { phone: '+92 300 1234567', email: 'a@example.com' }).expect(201);
    await by(c, times[2]!, { phone: '0092-300-1234567', email: 'b@example.com' }).expect(201);
    await by(c, times[3]!, { phone: '(0300) 123 4567', email: 'c@example.com' }).expect(429);
    await by(c, times[3]!, { phone: '0300 1234568' }).expect(201);
    // By now two with this email or this number, then three.
    await by(c, times[4]!, { phone: '0300 1234568', email: 'z@example.com' }).expect(201);
    await by(c, times[5]!, { email: 'z@example.com' }).expect(201);
    await by(c, times[6]!, { phone: '0300 1234568', email: 'z@example.com' }).expect(429);
    expect(await Booking.countDocuments({ coach: c.id })).toBe(6);
  });

  it('cannot get around that by asking many times at once', async () => {
    const c = await coach();
    const answers = await Promise.all((await slots(c)).slice(0, 8).map((s, i) => by(c, s, { phone: i % 2 ? '03001234567' : '+923001234567' })));
    for (const { status } of answers) expect([201, 429]).toContain(status);
    expect(await Booking.countDocuments({ coach: c.id })).toBeLessThanOrEqual(3);
  });

  it('is not mixed up with others who left the same field empty or half filled in', async () => {
    const c = await coach();
    const times = await slots(c);
    // Written in by the tutor, with no way to reach the student.
    await Booking.insertMany(times.slice(0, 12).map((s) => lesson(c.id, Date.parse(s), { status: 'held', client: { name: 'Hira', email: '', phone: '' } })));
    await by(c, times[12]!, { phone: '0300 1234567' }).expect(201);
    for (let i = 13; i < 18; i++) await by(c, times[i]!, { email: `s${i}@example.com`, phone: '0300' }).expect(201);
  });

  it('is counted through an index', async () => {
    const c = await coach();
    const now = Math.floor(Date.now() / HOUR) * HOUR;
    await Booking.insertMany(Array.from({ length: 300 }, (_, i) => lesson(c.id, now + i * HOUR, { price: 0 })));
    const find = vi.spyOn(Booking, 'find');
    const free = (await slots(c)).at(-1)!;
    await by(c, free, { phone: '0300 1234567', email: 'sam@example.com' }).expect(201);
    const filter = find.mock.calls.map(([f]) => f as object).find((f) => '$and' in f || '$or' in f)!;
    find.mockRestore();
    const plan = await Booking.collection.find(Booking.find(filter).cast(Booking) as object).explain('executionStats');
    expect(plan.executionStats.totalDocsExamined).toBeLessThan(5);
  });
});

describe('a busy tutor', () => {
  it("sees today's lessons, however many are planned after them", async () => {
    const c = await coach();
    const now = Math.floor(Date.now() / HOUR) * HOUR;
    await Booking.insertMany(Array.from({ length: 1700 }, (_, i) => lesson(c.id, now + (i - 100) * HOUR)));
    // Far away, but there is money to give back.
    await Booking.updateOne({ start: new Date(now + 1599 * HOUR) }, { status: 'cancelled', active: false, owed: true });
    const { items } = (await request(app).get('/api/coach/bookings').set(c.auth)).body as { items: { start: string }[] };
    const starts = items.map((b) => Date.parse(b.start));
    for (const h of [-1, 0, 1, 1599]) expect(starts).toContain(now + h * HOUR);
    expect(starts).toEqual([...starts].sort((a, b) => b - a));
  });

  it('is read through an index, not lesson by lesson', async () => {
    const c = await coach();
    const now = Math.floor(Date.now() / HOUR) * HOUR;
    await Booking.insertMany(Array.from({ length: 300 }, (_, i) => lesson(c.id, now + i * HOUR)));
    const coachId = new mongoose.Types.ObjectId(c.id);
    const read = async (filter: object) => ((await Booking.find(filter).explain('executionStats')) as unknown as { executionStats: { totalDocsExamined: number } }).executionStats.totalDocsExamined;
    expect(await read({ coach: coachId, status: 'held', holdUntil: { $lte: new Date() } })).toBe(0);
    expect(await read({ coach: coachId, 'client.email': 'sam@example.com', active: true })).toBe(0);
  });

  it('can add a monthly student after many others have stopped', async () => {
    const c = await coach();
    await MonthlyStudent.insertMany(Array.from({ length: 200 }, (_, i) => ({ coach: c.id, name: `Old ${i}`, fee: 1, currency: 'PKR', dueDay: 1, since: '2024-01', ended: true })));
    const add = () => request(app).post('/api/coach/monthly').set(c.auth).send({ name: 'Bilal', fee: 5000, dueDay: 1, since: '2026-12' });
    await add().expect(201);
    await MonthlyStudent.updateMany({ coach: c.id }, { ended: false });
    await add().expect(409);
  });
});

describe('one student and many times', () => {
  it('holds three at most, also when the requests arrive together', async () => {
    const c = await coach();
    const made = await Promise.all((await slots(c)).slice(0, 8).map((s) => book(c, s)));
    const kept = made.filter((r) => r.status === 201).length;
    expect(kept).toBeLessThanOrEqual(3);
    expect(await Booking.countDocuments({ coach: c.id })).toBe(kept);
  });

  it('counts holds that another running copy of the API has just saved', async () => {
    const c = await coach();
    const times = await slots(c);
    // Ids of two copies are not in order: these come after the one made below.
    await Booking.insertMany(times.slice(0, 3).map((s, i) => lesson(c.id, Date.parse(s), {
      _id: new mongoose.Types.ObjectId(`fffffffffffffffffffffff${i}`), status: 'held', client: { name: 'Sam', email: 'sam@example.com' }
    })));
    await book(c, times[3]!).expect(429);
    expect(await Booking.countDocuments({ coach: c.id })).toBe(3);
  });

  it('stops at ten that the tutor has not confirmed, paid or free', async () => {
    const c = await coach();
    const times = await slots(c);
    for (const s of times.slice(0, 5)) {
      const { body } = await book(c, s).expect(201);
      await request(app).post(`/api/bookings/${body.token}/payment`).send({ reference: 'TX 1' }).expect(200);
    }
    for (const s of times.slice(5, 10)) await book(c, s, undefined, c.call).expect(201);
    const { body } = await book(c, times[10]!).expect(429);
    expect(body.message).toMatch(/ten bookings/);
    await book(c, times[10]!, undefined, c.call).expect(429);
    // Someone else can still book, and so can the student once the tutor has answered.
    await book(c, times[11]!, 'hira@example.com').expect(201);
    const sent = await Booking.findOne({ status: 'sent' });
    await request(app).patch(`/api/coach/bookings/${sent!.id}`).set(c.auth).send({ action: 'confirm' }).expect(200);
    // A lesson that the monthly fee covers waits for nothing.
    await Booking.create(lesson(c.id, Date.parse(times[20]!), { price: 0, monthly: true, client: { name: 'Sam', email: 'sam@example.com' } }));
    await book(c, times[10]!).expect(201);
  });
});

describe('moving and repeating', () => {
  it('ends an unpaid hold when the lesson starts, also after it moved forward', async () => {
    const c = await coach('Ayesha Khan', { holdHours: 72 });
    const times = await slots(c);
    await book(c, times.at(-1)!).expect(201);
    const { id } = (await Booking.findOne({ coach: c.id }))!;
    await request(app).patch(`/api/coach/bookings/${id}`).set(c.auth).send({ start: times[0] }).expect(200);
    expect((await Booking.findById(id))!.holdUntil).toEqual(new Date(times[0]!));
  });

  it('names a week that the clocks make impossible', async () => {
    const c = await coach('Ayesha Khan', { timeZone: 'America/New_York' });
    // 02:30 in New York. On 14 March 2027 the clocks go from 02:00 to 03:00.
    const { body } = await request(app).post('/api/coach/bookings').set(c.auth)
      .send({ type: c.hour, start: '2027-03-07T07:30:00.000Z', weeks: 3, paid: true, name: 'Hira' }).expect(201);
    expect(body).toEqual({ made: 2, taken: ['2027-03-14T07:30:00.000Z'] });
  });

  it('refuses a year that can only be a slip', async () => {
    const c = await coach();
    for (const start of ['0027-03-01T10:00:00.000Z', '9999-12-31T10:00:00.000Z']) {
      await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.hour, start, paid: true, name: 'Hira' }).expect(400);
    }
  });
});

describe('saving', () => {
  it('works after signing up with a long name', async () => {
    const c = await coach('Muhammad Abdullah Al Rahmaani Siddiqui');
    expect(c.given).toBe('muhammad-abdullah-al-rahmaani');
    // Addresses given out before this was right end in a dash.
    const { body } = await request(app).put('/api/coach/profile').set(c.auth).send({ ...c.settings, slug: `${c.slug}-` }).expect(200);
    expect(body.slug).toBe(c.slug);
  });

  it('keeps what the request does not mention', async () => {
    const c = await coach('Ayesha Khan', { daysOff: ['2028-02-29'] });
    const { daysOff: _daysOff, ...rest } = c.settings;
    expect((await request(app).put('/api/coach/profile').set(c.auth).send(rest).expect(200)).body.daysOff).toEqual(['2028-02-29']);
    const student = { name: 'Bilal', fee: 5000, dueDay: 1 };
    const { body } = await request(app).post('/api/coach/monthly').set(c.auth).send({ ...student, phone: '0300 0000000', since: '2026-12' }).expect(201);
    expect((await request(app).patch(`/api/coach/monthly/${body._id}`).set(c.auth).send({ ...student, fee: 6000 }).expect(200)).body).toMatchObject({ fee: 6000, phone: '0300 0000000' });
  });

  it('answers 404 to an id that is none', async () => {
    const c = await coach();
    await request(app).patch('/api/coach/bookings/abc').set(c.auth).send({ note: 'x' }).expect(404);
    await request(app).patch('/api/coach/monthly/abc').set(c.auth).send({ ended: true }).expect(404);
  });
});

describe('the account', () => {
  it('leaves nothing behind when it is deleted while people book', async () => {
    const c = await coach();
    const times = await slots(c);
    let open = true;
    const answers: Promise<{ status: number }>[] = [];
    const crowd = (async () => {
      for (let i = 0; open && i < 150; i++) {
        answers.push(book(c, times[i]!, `p${i}@example.com`).then((r) => r));
        await new Promise((r) => setTimeout(r, 2));
      }
    })();
    await new Promise((r) => setTimeout(r, 20));
    await request(app).delete('/api/auth/account').set(c.auth).send({ current: 'secret123' }).expect(204);
    open = false;
    await crowd;
    expect((await Promise.all(answers)).filter((r) => r.status >= 500)).toEqual([]);
    expect(await Booking.countDocuments()).toBe(0);
  });

  it('refuses a new password that would be cut short', async () => {
    const urdu = 'پاسورڈ';
    const signUp = (password: string) => request(app).post('/api/auth/register').send({ name: 'Omar', email: 'o@example.com', password });
    expect((await signUp(urdu.repeat(7)).expect(400)).body.message).toMatch(/shorter/);
    await signUp(urdu.repeat(6)).expect(201);
  });

  it('checks a password for every sign-in, and logs none', async () => {
    await coach();
    const compare = vi.spyOn((await import('bcryptjs')).default, 'compare');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrong-one' }).expect(401);
    expect(compare).toHaveBeenCalledTimes(1);
    await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"password":"my-secret-pass"').expect(400);
    expect(log).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('a lesson the student did not come to', () => {
  const mark = (c: C, id: string, body: object) => request(app).patch(`/api/coach/bookings/${id}`).set(c.auth).send(body);
  const quarter = 900_000;
  const ago = (ms: number) => Math.floor((Date.now() - ms) / quarter) * quarter;
  const missed = async (c: C) => (await request(app).get('/api/coach/bookings').set(c.auth)).body.items.map((b: { missed: boolean }) => b.missed);

  it('is marked by the tutor, taken back, and not shown to the student', async () => {
    const c = await coach();
    const { id, token } = await Booking.create(lesson(c.id, ago(DAY), { note: 'Ask why' }));
    // Saved before the field was there.
    await Booking.collection.updateOne({ token }, { $unset: { missed: 1 } });
    expect(await missed(c)).toEqual([false]);
    for (const value of [true, true, false, true]) {
      expect((await mark(c, id, { missed: value }).expect(200)).body).toEqual({ status: 'confirmed', note: 'Ask why', missed: value });
      expect(await missed(c)).toEqual([value]);
    }
    const seen = await request(app).get(`/api/bookings/${token}`).expect(200);
    expect(seen.text).not.toContain('missed');
    for (const wrong of [{ missed: 'yes' }, { missed: true, note: 'x' }, { missed: null }]) await mark(c, id, wrong).expect(400);
  });

  it('has started, was confirmed, and is their own', async () => {
    const c = await coach();
    const { body } = await request(app).post('/api/auth/register').send({ name: 'Other', email: 'o@example.com', password: 'secret123' });
    const other = { ...c, auth: { Authorization: `Bearer ${body.token}` } };
    const make = async (start: number, extra: object = {}) => (await Booking.create(lesson(c.id, start, extra))).id as string;
    const past = await make(ago(3 * DAY));
    const refused = [
      [c, await make(ago(-HOUR))], [c, await make(ago(5 * DAY), { status: 'held' })], [c, await make(ago(6 * DAY), { status: 'sent' })],
      [c, await make(ago(7 * DAY), { status: 'cancelled', active: false })], [other, past]
    ] as const;
    for (const [who, id] of refused) {
      expect((await mark(who, id, { missed: true }).expect(409)).body.message).toBe('Only a confirmed lesson that has already started can be marked as missed.');
    }
    expect(await Booking.countDocuments({ missed: true })).toBe(0);
    await mark(c, await make(ago(0)), { missed: true }).expect(200);
  });

  it('counts again when it is moved: that is the make-up lesson', async () => {
    const c = await coach();
    const { id } = await Booking.create(lesson(c.id, ago(DAY)));
    await mark(c, id, { missed: true }).expect(200);
    expect((await mark(c, id, { start: new Date(ago(-2 * DAY)).toISOString() }).expect(200)).body).toEqual({ status: 'confirmed', note: '', missed: false });
    expect(await missed(c)).toEqual([false]);
  });
});

describe('a payment confirmed by mistake', () => {
  const act = (c: C, id: string, body: object) => request(app).patch(`/api/coach/bookings/${id}`).set(c.auth).send(body);
  const inserted = async (c: C, start: number, extra: object = {}) => (await Booking.create(lesson(c.id, start, extra))).id as string;
  const soon = () => Math.ceil(Date.now() / DAY) * DAY + 5 * DAY;

  it('goes back to the payment to check, with its reference', async () => {
    const c = await coach();
    const [start] = await slots(c);
    const { body: { token } } = await book(c, start!).expect(201);
    await request(app).post(`/api/bookings/${token}/payment`).send({ reference: '4471 9203' }).expect(200);
    const { id } = (await Booking.findOne({ token }))!;
    await act(c, id, { action: 'confirm' }).expect(200);
    expect((await act(c, id, { action: 'reopen' }).expect(200)).body.status).toBe('sent');
    expect((await request(app).get(`/api/bookings/${token}`)).body).toMatchObject({ status: 'sent', reference: '4471 9203', holdUntil: null, meetingLink: '' });
    await act(c, id, { action: 'reopen' }).expect(409);
  });

  it('gets the full time to pay again, also when the old one has run out', async () => {
    const c = await coach('Ayesha Khan', { holdHours: 48 });
    const start = (await slots(c)).find((s) => Date.parse(s) > Date.now() + 5 * DAY)!;
    const { body: { token } } = await book(c, start).expect(201);
    const { id } = (await Booking.findOne({ token }))!;
    await act(c, id, { action: 'confirm' }).expect(200);
    await Booking.updateOne({ _id: id }, { holdUntil: new Date(Date.now() - DAY) });
    await request(app).get('/api/coach/bookings').set(c.auth);
    expect((await act(c, id, { action: 'reopen' }).expect(200)).body.status).toBe('held');
    const { holdUntil, status } = (await request(app).get(`/api/bookings/${token}`)).body;
    expect(status).toBe('held');
    expect(Date.parse(holdUntil) - Date.now()).toBeGreaterThan(c.settings.holdHours * HOUR - 60_000);
    expect(await slots(c)).not.toContain(start);
  });

  it('never ends a lesson the tutor wrote in, or one that is over', async () => {
    const c = await coach();
    const written = await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.hour, start: new Date(soon()).toISOString(), paid: true, name: 'Hira' }).expect(201);
    expect(written.body.made).toBe(1);
    const mine = (await Booking.findOne({ 'client.name': 'Hira' }))!.id as string;
    const over = await inserted(c, soon() - 20 * DAY, { holdUntil: new Date(soon() - 21 * DAY) });
    for (const id of [mine, over]) {
      expect((await act(c, id, { action: 'reopen' }).expect(200)).body.status).toBe('held');
      await request(app).get('/api/coach/bookings').set(c.auth);
      expect(await Booking.findById(id)).toMatchObject({ status: 'held', active: true, holdUntil: null });
    }
  });

  it('is only for a paid lesson that is confirmed, and only for its tutor', async () => {
    const c = await coach();
    const wrong = [{ price: 0 }, { price: 0, monthly: true }, { monthly: true }, { status: 'held' }, { status: 'sent' }, { status: 'cancelled', active: false }, { status: 'expired', active: false }];
    for (const [i, extra] of wrong.entries()) await act(c, await inserted(c, soon() + i * 2 * HOUR, extra), { action: 'reopen' }).expect(409);
    const id = await inserted(c, soon() + DAY);
    const { body } = await request(app).post('/api/auth/register').send({ name: 'Other', email: 'o@example.com', password: 'secret123' });
    await request(app).patch(`/api/coach/bookings/${id}`).set({ Authorization: `Bearer ${body.token}` }).send({ action: 'reopen' }).expect(409);
    expect((await Booking.findById(id))!.status).toBe('confirmed');
  });

  it('and cancelled at the same moment is one or the other', async () => {
    const c = await coach();
    for (let i = 0; i < 8; i++) {
      const id = await inserted(c, soon() + i * 2 * HOUR);
      const [back, off] = await Promise.all([act(c, id, { action: 'reopen' }), act(c, id, { action: 'cancel' })]);
      expect(off.status).toBe(200);
      // Taken back first: nothing was paid, so nothing is owed. Cancelled first: the money has to go back.
      expect(await Booking.findById(id)).toMatchObject({ status: 'cancelled', active: false, owed: back.status === 409 });
    }
  });

  it('and moved at the same moment is not held beyond its new start', async () => {
    const c = await coach();
    const id = await inserted(c, soon() + 5 * DAY, { holdUntil: new Date(Date.now() - DAY) });
    const at = new Date(Math.ceil(Date.now() / HOUR) * HOUR + HOUR);
    const read = Booking.findOne.bind(Booking);
    const spy = vi.spyOn(Booking, 'findOne').mockImplementationOnce(((which: object) => read(which).then(async (found) => {
      await act(c, id, { action: 'reopen' }).expect(200);
      return found;
    })) as unknown as typeof Booking.findOne);
    await act(c, id, { start: at.toISOString() }).expect(200);
    spy.mockRestore();
    expect(await Booking.findById(id)).toMatchObject({ status: 'held', start: at, holdUntil: at });
  });
});
