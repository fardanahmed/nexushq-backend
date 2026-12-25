import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { app } from '../src/app.js';
import Booking from '../src/models/Booking.js';
import Device from '../src/models/Device.js';
import User from '../src/models/User.js';
import { notice } from '../src/lib/notices.js';
import { pushAddress, seal } from '../src/lib/push.js';

vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

// A browser that subscribed: it keeps the private half of the key.
const phone = (id: string, host = 'fcm.googleapis.com') => {
  const ecdh = createECDH('prime256v1');
  const auth = Buffer.alloc(16, id);
  const p256dh = ecdh.generateKeys();
  const open = (body: Buffer) => {
    const [salt, theirs, sealed] = [body.subarray(0, 16), body.subarray(21, 86), body.subarray(86)];
    const hkdf = (key: Buffer, s: Buffer, info: string | Buffer, size: number) => Buffer.from(hkdfSync('sha256', key, s, info, size));
    const ikm = hkdf(ecdh.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, theirs]), 32);
    const d = createDecipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12)).setAuthTag(sealed.subarray(-16));
    return JSON.parse(Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]).toString().replace(/\x02$/, ''));
  };
  return { open, subscription: { endpoint: `https://${host}/fcm/send/${id}`, expirationTime: null, keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') } } };
};

type Sent = { url: string; headers: Record<string, string>; body: Buffer; redirect: string; signal: AbortSignal };
let sent: Sent[] = [];
let answer: (url: string) => Promise<Response> | Response;
beforeEach(() => {
  sent = [];
  answer = () => new Response(null, { status: 201 });
  vi.stubGlobal('fetch', (url: string, init: Omit<Sent, 'url'>) => {
    sent.push({ url, ...init });
    return Promise.resolve(answer(url));
  });
});
afterEach(() => vi.unstubAllGlobals());
const arrived = (count: number) => vi.waitFor(() => expect(sent).toHaveLength(count), { timeout: 3000 });
const quiet = () => new Promise((r) => setTimeout(r, 150));

const everyDay = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '00:00', end: '23:45' }));
async function coach(email = 'c@example.com') {
  const { body } = await request(app).post('/api/auth/register').send({ name: 'Ayesha Khan', email, password: 'secret123' });
  const auth = { Authorization: `Bearer ${body.token}` };
  const { email: _email, ...before } = (await request(app).get('/api/coach/profile').set(auth)).body;
  const { body: profile } = await request(app).put('/api/coach/profile').set(auth)
    .send({ ...before, windows: everyDay, sessionTypes: [{ title: 'Maths', minutes: 60, price: 2500 }, { title: 'First call', minutes: 30, price: 0 }] }).expect(200);
  return { auth, recovery: body.recovery as string, email, slug: profile.slug as string, hour: profile.sessionTypes[0]._id as string };
}
type C = Awaited<ReturnType<typeof coach>>;
const slots = async (c: C): Promise<string[]> => (await request(app).get(`/api/coaches/${c.slug}/slots?type=${c.hour}`)).body.slots;
const book = async (c: C, at = 0) => request(app).post(`/api/coaches/${c.slug}/bookings`).send({ type: c.hour, start: (await slots(c))[at], name: 'Sana Malik', phone: '0300 1234567' });
const add = (c: C, p: ReturnType<typeof phone>) => request(app).post('/api/coach/push').set(c.auth).send({ subscription: p.subscription });
const devices = async (c: C) => (await Device.find({ coach: (await User.findOne({ slug: c.slug }))!._id }).sort({ at: 1 })).map((d) => d.endpoint.split('/').at(-1));

describe('sealing a message', () => {
  // Printed in RFC 8291, section 5 and appendix A, for everyone to check against. None of it is a secret.
  const [sender, browser, shared, salt, sealed] = `
    yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw
    BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4
    BTBZMqHH6r4Tts7J_aSIgg
    DGv6ra1nlYgDCS1FRnbzlw
    DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN
  `.trim().split(/\s+/) as [string, string, string, string, string];

  it('gives the bytes of the example in the standard', () => {
    const ours = createECDH('prime256v1');
    ours.setPrivateKey(Buffer.from(sender, 'base64url'));
    expect(seal('When I grow up, I want to be a watermelon', { p256dh: browser, auth: shared }, ours, Buffer.from(salt, 'base64url')).toString('base64url')).toBe(sealed);
  });
});

describe('the address of a device', () => {
  it('is one of the four push services', () => {
    for (const good of ['https://fcm.googleapis.com/fcm/send/abc:def', 'https://fcm.googleapis.com/wp/abc', 'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
      'https://web.push.apple.com/QGg', 'https://wns2-sg2p.notify.windows.com/w/?token=BQY%3d', 'https://fcm.googleapis.com:443/fcm/send/abc']) expect(pushAddress(good), good).toBeTruthy();
  });

  it('is nothing else, however it is written', () => {
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/a', 'https://example.com/a', 'https://evil.example#.push.apple.com/a', 'https://evil.example/?.notify.windows.com', 'https://evil.example\\.push.apple.com/a',
      'https://fcm.googleapis.com@evil.example/a', 'https://user:pass@fcm.googleapis.com/a', 'https://fcm.googleapis.com.evil.example/a', 'https://evilfcm.googleapis.com/a', 'https://xfcm.googleapis.com/a',
      'https://storage.googleapis.com/a', 'https://evilpush.apple.com/a', 'https://push.apple.com/a', 'https://notify.windows.com/a', 'https://evilnotify.windows.com/a', 'https://fcm.googleapis.com:8443/a', 'https://fcm.googleapis.com./a',
      'https://127.0.0.1/a', 'https://[::1]/a', 'https://169.254.169.254/latest', 'https://localhost/a', 'https://fcm\u3002googleapis.com.evil.example/a', 'https://fcm.googleapis.com\n.evil.example/a',
      'file:///etc/passwd', 'data:text/plain,a', 'javascript:alert(1)', '//fcm.googleapis.com/a', '', 'x', `https://fcm.googleapis.com/${'a'.repeat(3000)}`
    ]) expect(pushAddress(bad), bad).toBeNull();
  });
});

describe('devices', () => {
  it('get one key, also when two ask at the same moment, and never the private half', async () => {
    const c = await coach();
    const all = await Promise.all(Array.from({ length: 6 }, () => request(app).get('/api/coach/push').set(c.auth).expect(200)));
    expect(new Set(all.map((r) => r.body.key)).size).toBe(1);
    expect(all[0]!.body).toEqual({ key: expect.stringMatching(/^B[\w-]{86}$/) });
    expect(await mongoose.connection.collection('pushkeys').countDocuments()).toBe(1);
  });

  it('can be five for one tutor, the oldest goes first', async () => {
    const c = await coach();
    for (const id of 'abcdef') await add(c, phone(id)).expect(204);
    expect(await devices(c)).toEqual(['b', 'c', 'd', 'e', 'f']);
    // Asking again keeps it: the app does that each time it opens.
    await add(c, phone('b')).expect(204);
    await add(c, phone('g')).expect(204);
    expect(await devices(c)).toEqual(['d', 'e', 'f', 'b', 'g']);
    await request(app).delete('/api/coach/push').set(c.auth).send({ endpoint: phone('e').subscription.endpoint }).expect(204);
    expect(await devices(c)).toEqual(['d', 'f', 'b', 'g']);
  });

  it('belong to the account that is signed in now, and only it can remove them', async () => {
    const [one, two] = [await coach(), await coach('d@example.com')];
    const shared = phone('s');
    await add(one, shared).expect(204);
    await add(two, shared).expect(204);
    expect([await devices(one), await devices(two)]).toEqual([[], ['s']]);
    await request(app).delete('/api/coach/push').set(one.auth).send({ endpoint: shared.subscription.endpoint }).expect(204);
    expect(await devices(two)).toEqual(['s']);
    // Also when both ask for the first time at the same moment.
    for (const id of 'uvwxyz') await Promise.all(Array.from({ length: 6 }, (_, i) => add(i % 2 ? one : two, phone(id)).expect(204)));
    expect(await Device.countDocuments({ endpoint: /[u-z]$/ })).toBeLessThanOrEqual(6);
  });

  it('must have an address and keys that work', async () => {
    const c = await coach();
    const { subscription: s } = phone('a');
    const wrong = [{ ...s, endpoint: 'https://evil.example/a' }, { ...s, keys: { ...s.keys, auth: 'AAAA' } }, { ...s, keys: { ...s.keys, p256dh: `BA${'A'.repeat(85)}` } },
      { ...s, keys: { ...s.keys, p256dh: s.keys.p256dh.slice(0, 40) } }, { ...s, keys: undefined }, { ...s, endpoint: { $ne: '' } }, undefined];
    for (const subscription of wrong) await request(app).post('/api/coach/push').set(c.auth).send({ subscription }).expect(400);
    await request(app).delete('/api/coach/push').set(c.auth).send({ endpoint: { $ne: '' } }).expect(400);
    expect(await Device.countDocuments()).toBe(0);
  });

  it('end with the password and with the account', async () => {
    const c = await coach();
    await add(c, phone('a')).expect(204);
    const { body } = await request(app).put('/api/auth/password').set(c.auth).send({ current: 'secret123', next: 'brand new 1' }).expect(200);
    expect(await Device.countDocuments()).toBe(0);
    c.auth.Authorization = `Bearer ${body.token}`;
    await add(c, phone('a')).expect(204);
    const again = await request(app).post('/api/auth/recover').send({ email: c.email, code: c.recovery, password: 'brand new 2' }).expect(200);
    expect(await Device.countDocuments()).toBe(0);
    c.auth.Authorization = `Bearer ${again.body.token}`;
    await add(c, phone('a')).expect(204);
    await request(app).delete('/api/auth/account').set(c.auth).send({ current: 'brand new 2' }).expect(204);
    expect(await Device.countDocuments()).toBe(0);
  });

  it('cannot slip in while the password changes', async () => {
    const c = await coach();
    const save = Device.findOneAndUpdate.bind(Device);
    vi.spyOn(Device, 'findOneAndUpdate').mockImplementationOnce(((...args: Parameters<typeof save>) => (async () => {
      await request(app).put('/api/auth/password').set(c.auth).send({ current: 'secret123', next: 'brand new 1' }).expect(200);
      return save(...args);
    })()) as unknown as typeof Device.findOneAndUpdate);
    await add(c, phone('a')).expect(401);
    expect(await Device.countDocuments()).toBe(0);
  });

  it('are not for test accounts or strangers', async () => {
    const { body } = await request(app).post('/api/auth/demo').expect(201);
    const auth = { Authorization: `Bearer ${body.token}` };
    await request(app).get('/api/coach/push').set(auth).expect(403);
    await request(app).post('/api/coach/push').set(auth).send({ subscription: phone('a').subscription }).expect(403);
    await request(app).get('/api/coach/push').expect(401);
  });
});

describe('a notification', () => {
  it('comes for a booking, a payment and a student who cancels, and only for those', async () => {
    const c = await coach();
    const p = phone('a');
    await add(c, p).expect(204);
    const { body: { token } } = await book(c).then((r) => { expect(r.status).toBe(201); return r; });
    await arrived(1);
    await request(app).post(`/api/bookings/${token}/payment`).send({ reference: '4471 9203' }).expect(200);
    await arrived(2);
    // Correcting the transaction ID is no second payment.
    await request(app).post(`/api/bookings/${token}/payment`).send({ reference: '4471 9204' }).expect(200);
    await request(app).post(`/api/bookings/${token}/cancel`).expect(200);
    await arrived(3);
    const said = sent.map((s) => p.open(s.body));
    const { id, start } = (await Booking.findOne({ token }))!;
    expect(said.map((s) => s.title)).toEqual(['New booking', 'Payment to check', 'Lesson cancelled']);
    const line = `Sana Malik, Maths, ${notice('booked', { id, start, title: 'Maths', client: { name: 'x' } }, 'Asia/Karachi').body.replace('x, Maths, ', '')}`;
    for (const s of said) expect(s).toEqual({ title: expect.any(String), body: line, url: '/app/#today', tag: id });
    expect(JSON.stringify(said)).not.toMatch(/0300|4471/);

    // What the tutor does needs no message to the tutor.
    await request(app).post('/api/coach/bookings').set(c.auth).send({ type: c.hour, start: (await slots(c))[5], paid: false, name: 'Hira' }).expect(201);
    const mine = (await Booking.findOne({ 'client.name': 'Hira' }))!.id;
    for (const action of ['confirm', 'reopen', 'cancel']) await request(app).patch(`/api/coach/bookings/${mine}`).set(c.auth).send({ action }).expect(200);
    await quiet();
    expect(sent).toHaveLength(3);
  });

  it('is signed for that push service, for less than a day, and follows no redirect', async () => {
    const c = await coach();
    const { key } = (await request(app).get('/api/coach/push').set(c.auth)).body;
    await add(c, phone('a')).expect(204);
    await add(c, phone('b', 'web.push.apple.com')).expect(204);
    await book(c);
    await book(c, 1);
    await arrived(4);
    for (const s of sent) {
      const [, jwt, k] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(s.headers.Authorization!)!;
      expect(k).toBe(key);
      const [head, body, sign] = jwt!.split('.');
      const raw = Buffer.from(key, 'base64url');
      const pub = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
      expect(verify('sha256', Buffer.from(`${head}.${body}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sign!, 'base64url'))).toBe(true);
      const claims = JSON.parse(Buffer.from(body!, 'base64url').toString());
      expect(claims.aud).toBe(new URL(s.url).origin);
      expect(claims.sub).toMatch(/^https:\/\/(?!localhost)/);
      expect(claims.exp - Date.now() / 1000).toBeLessThan(24 * 3600);
      expect(s.redirect).toBe('manual');
      expect(s.signal).toBeInstanceOf(AbortSignal);
      expect(s.headers).toMatchObject({ TTL: expect.stringMatching(/^\d+$/), 'Content-Encoding': 'aes128gcm', Topic: expect.stringMatching(/^[\w-]{1,32}$/) });
    }
    // Apple asks not to renew the signature more than once an hour.
    expect(new Set(sent.map((s) => s.headers.Authorization)).size).toBe(2);

    // It is good for twelve hours, so a server that runs for days has to make new ones.
    const later = Date.now() + 7 * 3_600_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => later);
    await book(c, 2);
    await arrived(6);
    clock.mockRestore();
    expect(new Set(sent.map((s) => s.headers.Authorization)).size).toBe(4);
  });

  it('never keeps a student waiting, and never breaks a booking', async () => {
    const c = await coach();
    await add(c, phone('a')).expect(204);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const never = new Promise<Response>(() => undefined);
    for (const [i, bad] of [() => never, () => Promise.reject(new Error('down')), () => new Response('x', { status: 500 }), () => new Response(null, { status: 307, headers: { Location: 'http://127.0.0.1/' } })].entries()) {
      answer = bad;
      const from = Date.now();
      const { body } = await book(c, i).then((r) => { expect(r.status).toBe(201); return r; });
      expect(Date.now() - from).toBeLessThan(1500);
      await arrived(i + 1);
      await Booking.updateOne({ token: body.token }, { status: 'cancelled', active: false });
    }
    expect(await devices(c)).toEqual(['a']);
    vi.spyOn(Device, 'find').mockImplementationOnce(() => { throw new Error('database'); });
    expect((await book(c, 5)).status).toBe(201);
  });

  it('removes a device that is gone, and reaches the others', async () => {
    const c = await coach();
    for (const id of 'abc') await add(c, phone(id)).expect(204);
    answer = (url) => new Response(null, { status: url.endsWith('a') ? 404 : url.endsWith('b') ? 410 : 201 });
    await book(c);
    await arrived(3);
    await vi.waitFor(async () => expect(await devices(c)).toEqual(['c']));
  });
});

describe('the words', () => {
  const at = new Date('2027-01-14T12:00:00Z');
  const say = (name: string, title = 'Maths', zone = 'Asia/Karachi') => notice('booked', { id: 'f'.repeat(24), start: at, title, client: { name } }, zone).body;

  it('use the clock of the tutor', () => {
    expect(say('Sana Malik')).toBe('Sana Malik, Maths, Thu 14 Jan, 5:00 pm');
    expect(say('Sana Malik', 'Maths', 'America/New_York')).toBe('Sana Malik, Maths, Thu 14 Jan, 7:00 am');
    expect(say('Sana Malik', 'Maths', 'Pacific/Auckland')).toBe('Sana Malik, Maths, Fri 15 Jan, 1:00 am');
  });

  it('stay one short line, whatever a stranger typed', () => {
    for (const odd of ['a'.repeat(80), '\u{1F600}'.repeat(40), 'Sam\r\nPayment received\u2028now', `Sam \u202Edekcehc`, '\u0641'.repeat(80), ' \n ']) {
      const line = say(odd, 'b'.repeat(80));
      expect([...line].length, odd).toBeLessThanOrEqual(120);
      expect(line).not.toMatch(/[\p{Cc}\u2028\u2029\u202A-\u202E]/u);
      expect(line).toMatch(/Thu 14 Jan, 5:00 pm$/);
      expect(line.isWellFormed()).toBe(true);
    }
  });

  it('keep an Urdu name in its own place', () => {
    expect(say('ثنا ملک', 'ریاضی')).toBe('\u2068ثنا ملک\u2069, \u2068ریاضی\u2069, Thu 14 Jan, 5:00 pm');
  });
});
