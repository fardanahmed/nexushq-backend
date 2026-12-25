import bcrypt from 'bcryptjs';
import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';
import { app } from '../src/app.js';
import User from '../src/models/User.js';

vi.mock('express-rate-limit', () => ({ rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const email = 'c@example.com';
const post = (path: string, body: object, token = '') => request(app).post(`/api/auth/${path}`).set(token ? { Authorization: `Bearer ${token}` } : {}).send(body);
const signUp = async (): Promise<{ token: string; recovery: string }> => (await post('register', { name: 'Ayesha Khan', email, password: 'secret123' }).expect(201)).body;
const recover = (code: string, password = 'brand new 1') => post('recover', { email, code, password });
const me = (token: string) => request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
const profile = async (token: string) => (await request(app).get('/api/coach/profile').set('Authorization', `Bearer ${token}`)).body;

describe('a forgotten password', () => {
  it('gives a code at sign-up that is easy to copy by hand, and keeps only its hash', async () => {
    const codes = [(await signUp()).recovery];
    expect(JSON.stringify(await User.collection.findOne({ email }))).not.toContain(codes[0]!.slice(0, 4));
    for (let i = 0; i < 20; i++) codes.push((await post('register', { name: 'A B C', email: `${i}@example.com`, password: 'secret123' })).body.recovery);
    // None of 0 O 1 I L, 2 Z, 5 S, 8 B or U V twice.
    for (const code of codes) expect(code).toMatch(/^[2-9ACDEFGHJKMNPQRTVWXY]{4}(-[2-9ACDEFGHJKMNPQRTVWXY]{4}){3}$/);
    expect(new Set(codes).size).toBe(21);
  }, 30_000);

  it('sets a new password, however the code is typed, and signs everyone else out', async () => {
    const old = await signUp();
    const { body } = await recover(` ${old.recovery.toLowerCase().replaceAll('-', ' \u2013 ')} `).expect(200);
    await me(body.token).expect(200);
    // Also a sign-in from the very same second.
    await me(old.token).expect(401);
    await post('login', { email, password: 'secret123' }).expect(401);
    await post('login', { email, password: 'brand new 1' }).expect(200);
    await recover(old.recovery, 'someone else').expect(401);
    await recover(body.recovery, 'brand new 2').expect(200);
    await post('login', { email, password: 'brand new 2' }).expect(200);
  });

  it('uses a code once, also when it is sent five times at the same moment', async () => {
    const { recovery } = await signUp();
    const answers = await Promise.all([1, 2, 3, 4, 5].map((n) => recover(recovery, `password ${n}`)));
    const won = answers.findIndex((r) => r.status === 200);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 401, 401, 401, 401]);
    await post('login', { email, password: `password ${won + 1}` }).expect(200);
  });

  it('answers the same for an unknown email, a wrong code, and an account without a code', async () => {
    const { token } = await signUp();
    const wrong = await recover('K7QP-M42X-9TRD-HW3E').expect(401);
    await User.updateOne({ email }, { $unset: { recovery: 1 } });
    for (const code of ['K7QP-M42X-9TRD-HW3E', '-', 'undefined']) expect((await recover(code).expect(401)).body).toEqual(wrong.body);
    expect((await post('recover', { email: 'nobody@example.com', code: 'K7QP-M42X-9TRD-HW3E', password: 'brand new 1' }).expect(401)).body).toEqual(wrong.body);
    await me(token).expect(200);
    await post('recover', { email, code: { $ne: null }, password: 'brand new 1' }).expect(400);
    await recover('K7QP-M42X-9TRD-HW3E', 'short').expect(400);
  });

  it('gives a new code to someone who is signed in and knows the password', async () => {
    const first = await signUp();
    // An account from before there were codes.
    await User.updateOne({ email }, { $unset: { recovery: 1 } });
    expect((await profile(first.token)).hasRecovery).toBe(false);
    await post('recovery', { current: 'secret123' }).expect(401);
    await post('recovery', { current: 'wrong one' }, first.token).expect(403);
    const { body } = await post('recovery', { current: 'secret123' }, first.token).expect(200);
    expect(Object.keys(body)).toEqual(['recovery']);
    const { body: second } = await post('recovery', { current: 'secret123' }, first.token).expect(200);
    const shown = await profile(first.token);
    expect(shown.hasRecovery).toBe(true);
    expect(shown.recovery).toBeUndefined();
    await recover(body.recovery).expect(401);
    await recover(second.recovery).expect(200);
  });

  it('wins against someone who changes the password with the old one at the same moment', async () => {
    for (let i = 0; i < 4; i++) {
      await User.deleteMany({});
      const { token, recovery } = await signUp();
      const [, answer] = await Promise.all([
        request(app).put('/api/auth/password').set('Authorization', `Bearer ${token}`).send({ current: 'secret123', next: 'not the owner' }),
        recover(recovery).expect(200)
      ]);
      await me(answer.body.token).expect(200);
      await post('login', { email, password: 'brand new 1' }).expect(200);
    }
  });

  it('leaves test accounts without one', async () => {
    const { body } = await post('demo', {}).expect(201);
    expect(Object.keys(body)).toEqual(['token']);
    expect((await profile(body.token)).hasRecovery).toBe(false);
  });
});

it('gives no new code when the password was replaced a moment ago', async () => {
  const { token } = await signUp();
  const compare = vi.spyOn(bcrypt, 'compare').mockImplementationOnce(async () => {
    await User.updateOne({ email }, { password: 'another one' });
    return true;
  });
  await post('recovery', { current: 'secret123' }, token).expect(403);
  // Someone without an account waits as long as someone with one: there is always a whole hash to compare.
  await post('login', { email: 'nobody@example.com', password: 'secret123' }).expect(401);
  expect(compare.mock.lastCall![1]).toMatch(/^\$2b\$10\$.{53}$/);
  compare.mockRestore();
});

it('signs out a sign-in from the same second when the password is changed', async () => {
  const { token } = await signUp();
  const { body } = await request(app).put('/api/auth/password').set('Authorization', `Bearer ${token}`).send({ current: 'secret123', next: 'brand new 1' }).expect(200);
  await me(token).expect(401);
  await me(body.token).expect(200);
});
