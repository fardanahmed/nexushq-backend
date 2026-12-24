import ICAL from 'ical.js';
import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';
import { app } from '../src/app.js';
import Booking from '../src/models/Booking.js';
import User from '../src/models/User.js';
import { ticks } from '../src/lib/slots.js';

vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const DAY = 86_400_000;
const noon = Math.floor(Date.now() / DAY) * DAY + 12 * 3_600_000;
const link = 'https://meet.example.com/a,b;c?x=1&y=2';

async function coach(name = 'Ayesha Khan', email = 'c@example.com') {
  const { body } = await request(app).post('/api/auth/register').send({ name, email, password: 'secret123' }).expect(201);
  const auth = { Authorization: `Bearer ${body.token}` };
  const { email: _email, ...before } = (await request(app).get('/api/coach/profile').set(auth)).body;
  await request(app).put('/api/coach/profile').set(auth).send({ ...before, meetingLink: link }).expect(200);
  return { auth, id: (await User.findOne({ email }))!.id as string };
}
type C = Awaited<ReturnType<typeof coach>>;
let n = 0;
const lesson = (c: C, days: number, extra: object = {}) => Booking.create({
  coach: c.id, token: `token-${++n}`, title: 'Maths', minutes: 60, price: 2500, currency: 'PKR', start: new Date(noon + days * DAY), ticks: ticks(noon + days * DAY, 60),
  status: 'confirmed', client: { name: 'Sana Malik', email: 'sana@example.com', phone: '0300 1234567' }, reference: '4471 9203', note: 'pays late', ...extra
});
// Without ids and times, whose digits can look like a price or a phone number.
const words = (ics: string) => ics.replace(/^(UID|DT\w+|SEQUENCE):.*$/gm, '');
const make = async (c: C): Promise<string> => (await request(app).post('/api/coach/calendar').set(c.auth).expect(201)).body.path;
const read = (path: string) => request(app).get(`/api${path}`).buffer(true).parse((res, done) => {
  const parts: Buffer[] = [];
  res.on('data', (d: Buffer) => parts.push(d)).on('end', () => done(null, Buffer.concat(parts)));
});
const text = async (path: string): Promise<string> => ((await read(path).expect(200)).body as Buffer).toString('utf8');
// Read by the parser of Thunderbird, not by our own idea of the format.
const events = (ics: string) => new ICAL.Component(ICAL.parse(ics)).getAllSubcomponents('vevent').map((v) => {
  const e = new ICAL.Event(v);
  return { uid: e.uid, summary: e.summary, description: e.description, start: e.startDate.toJSDate(), end: e.endDate.toJSDate(), status: v.getFirstPropertyValue('status'), sequence: e.sequence, stamp: String(v.getFirstPropertyValue('dtstamp')) };
});

describe('the link to the calendar', () => {
  it('is shown once, kept only as a hash, and replaced by the next one', async () => {
    const c = await coach();
    const has = async () => (await request(app).get('/api/coach/profile').set(c.auth)).body.hasCalendar;
    expect(await has()).toBe(false);
    const first = await make(c);
    // 128 random bits are 22 letters.
    expect(first).toMatch(/^\/calendar\/[\w-]{22,}\.ics$/);
    expect(await has()).toBe(true);
    const secret = first.slice(10, -4);
    expect(JSON.stringify(await User.collection.findOne({}))).not.toContain(secret);
    expect(JSON.stringify((await request(app).get('/api/coach/profile').set(c.auth)).body)).not.toContain(secret);
    const second = await make(c);
    expect(second).not.toBe(first);
    await read(first).expect(404);
    await read(second).expect(200);
    await request(app).delete('/api/coach/calendar').set(c.auth).expect(204);
    await read(second).expect(404);
    expect(await has()).toBe(false);
  });

  it('says nothing about a wrong one', async () => {
    const c = await coach();
    const path = await make(c);
    for (const wrong of ['/calendar/x.ics', `/calendar/${'a'.repeat(24)}.ics`, path.slice(0, -4), `${path}x`, '/calendar/.ics', '/calendar/undefined.ics', '/calendar/null.ics', '/calendar/%00.ics', '/calendar/[$ne].ics']) {
      const { body, headers } = await read(wrong).expect(404);
      expect(String(body), wrong).not.toMatch(/calendar|VCAL|Ayesha/i);
      expect(headers['content-type']).not.toMatch(/calendar/);
    }
    await request(app).post('/api/coach/calendar').expect(401);
  });

  it('ends with the account, and works for a test account while it lasts', async () => {
    const c = await coach();
    const path = await make(c);
    await request(app).delete('/api/auth/account').set(c.auth).send({ current: 'secret123' }).expect(204);
    await read(path).expect(404);
    const { body } = await request(app).post('/api/auth/demo').expect(201);
    const demo = await make({ auth: { Authorization: `Bearer ${body.token}` }, id: '' });
    expect(events(await text(demo)).length).toBeGreaterThan(3);
    await User.updateOne({ demoUntil: { $ne: null } }, { demoUntil: new Date(Date.now() - 1) });
    await read(demo).expect(404);
  });
});

describe('the calendar', () => {
  it('has the lessons that are on, each with who, what, when and the link to the call', async () => {
    const c = await coach();
    const other = await coach('Somebody Else', 'o@example.com');
    await lesson(other, 1);
    const sure = await lesson(c, 1);
    await lesson(c, 2, { status: 'held', holdUntil: new Date(noon + DAY) });
    await lesson(c, 3, { status: 'sent' });
    await lesson(c, 4, { status: 'cancelled', active: false });
    await lesson(c, 5, { status: 'expired', active: false });
    // This one ran out a minute ago, but nobody has looked since.
    await lesson(c, 6, { status: 'held', holdUntil: new Date(Date.now() - 60_000) });
    for (const days of [-61, -59, 699, 701]) await lesson(c, days);
    // A time that looks like the price: 16:25:00.
    await Booking.collection.updateOne({ _id: sure._id }, { $set: { updatedAt: new Date('2026-12-24T16:25:00Z') } });
    const path = await make(c);
    const res = await read(path).expect(200);
    expect(res.headers['content-type']).toBe('text/calendar; charset=utf-8');
    expect(res.headers['cache-control']).toBe('private, max-age=300');
    const found = events(res.body.toString());
    expect(found.map((e) => [Math.round((e.start.getTime() - noon) / DAY), e.status])).toEqual([[-59, 'CONFIRMED'], [1, 'CONFIRMED'], [2, 'TENTATIVE'], [3, 'TENTATIVE'], [699, 'CONFIRMED']]);
    expect(found[1]).toMatchObject({ summary: 'Sana Malik, Maths', description: link, start: sure.start, end: new Date(sure.start.getTime() + 3_600_000) });
    expect(new Set(found.map((e) => e.uid)).size).toBe(5);
    expect(words(res.body.toString())).not.toMatch(/0300|sana@|4471|pays late|2500|PKR|token-/);
    // The same bytes when nothing has changed, so a program that asks every few minutes gets a short answer.
    expect(await text(path)).toBe(res.body.toString());
    await read(path).set('If-None-Match', res.headers.etag!).expect(304);
  });

  it('moves a lesson that moved, and drops one that was cancelled', async () => {
    const c = await coach();
    const b = await lesson(c, 1);
    // Written a while ago, as in real life.
    await Booking.collection.updateOne({ _id: b._id }, { $set: { createdAt: new Date(Date.now() - DAY), updatedAt: new Date(Date.now() - DAY) } });
    const path = await make(c);
    const [before] = events(await text(path));
    await request(app).patch(`/api/coach/bookings/${b.id}`).set(c.auth).send({ start: new Date(noon + 2 * DAY).toISOString() }).expect(200);
    const [after] = events(await text(path));
    expect(after!.uid).toBe(before!.uid);
    expect(after!.start.getTime() - before!.start.getTime()).toBe(DAY);
    expect(after!.sequence).toBeGreaterThan(before!.sequence);
    expect(after!.stamp > before!.stamp).toBe(true);
    await request(app).patch(`/api/coach/bookings/${b.id}`).set(c.auth).send({ action: 'cancel' }).expect(200);
    expect(events(await text(path))).toEqual([]);
  });

  it('stays one event, whatever a stranger calls themselves', async () => {
    const c = await coach();
    const names: [string, string][] = [
      ['Sam\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Fake', 'Sam END:VEVENT BEGIN:VEVENT SUMMARY:Fake'],
      ['a\\nb;c,d\\', 'a\\nb;c,d\\'], ['x\u2028BEGIN:VALARM\u0085y\u0000z\tq', 'x BEGIN:VALARM y z q'], ['"quoted": ^n', '"quoted": ^n'],
      ['ثنا ملک '.repeat(9).trim(), 'ثنا ملک '.repeat(9).trim()], ['\u{1F9D1}\u200D\u{1F3EB}'.repeat(12), '\u{1F9D1}\u200D\u{1F3EB}'.repeat(12)], ['half \uD83D', 'half \uFFFD'], ['é'.repeat(80), 'é'.repeat(80)]
    ];
    for (const [i, [name]] of names.entries()) await lesson(c, i + 1, { client: { name }, title: 'Maths; a, b' });
    const raw = (await read(await make(c)).expect(200)).body as Buffer;
    expect(events(raw.toString()).map((e) => e.summary)).toEqual(names.map(([, shown]) => `${shown}, Maths; a, b`));
    // RFC 5545: lines end with CR LF and have at most 75 bytes, and no letter is cut in half.
    const lines = raw.toString('latin1').split('\r\n');
    expect(lines.at(-1)).toBe('');
    for (const line of lines) {
      expect(line).not.toMatch(/[\r\n]/);
      expect(line.length, line).toBeLessThanOrEqual(75);
      expect(() => new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(line, 'latin1'))).not.toThrow();
    }
    expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(names.length);
  });

  it('has the new name, and every lesson keeps the id it had under the old one', async () => {
    const c = await coach();
    const b = await lesson(c, 1);
    const ics = await text(await make(c));
    expect(ics).toContain('X-WR-CALNAME:Till Paid');
    // With another id everyone who has the calendar already would see each lesson twice.
    expect(events(ics)[0]!.uid).toBe(`${b.id}@nexushq.tech`);
  });

  it('is a valid one also without any lesson', async () => {
    const ics = await text(await make(await coach()));
    expect(events(ics)).toEqual([]);
    // The format asks for at least one part inside.
    expect(new ICAL.Component(ICAL.parse(ics)).getAllSubcomponents().length).toBeGreaterThan(0);
  });
});

describe('one lesson for the student', () => {
  it('has the tutor and the link, once it is confirmed', async () => {
    const c = await coach();
    const b = await lesson(c, 1);
    const ics = await text(`/bookings/${b.token}/lesson.ics`);
    expect(events(ics)).toEqual([expect.objectContaining({ summary: 'Ayesha Khan, Maths', description: link, start: b.start, status: 'CONFIRMED' })]);
    expect(words(ics)).not.toMatch(/Sana|0300|sana@|4471|pays late|c@example/);
    for (const status of ['held', 'sent', 'cancelled', 'expired']) {
      await Booking.updateOne({ _id: b._id }, { status });
      await request(app).get(`/api/bookings/${b.token}/lesson.ics`).expect(404);
    }
    await request(app).get('/api/bookings/nobody/lesson.ics').expect(404);
  });
});
