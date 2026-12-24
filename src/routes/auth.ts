import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { isDuplicate } from '../lib/bookings.js';
import { removeCoaches } from '../lib/account.js';
import { fillSample, sampleProfile } from '../lib/sample.js';

const router = Router();

// bcrypt reads only the first 72 bytes of a password. An Urdu letter takes two.
const newPassword = z.string().min(8).refine((p) => Buffer.byteLength(p) <= 72, 'too long, use a shorter one');
// Matches no password. Compared when nobody has the email, so that both answers take the same time.
const NOBODY = `$2b$10$${'x'.repeat(53)}`;
const login = z.object({ email: z.email(), password: z.string().min(1).max(72) });
const register = z.object({ name: z.string().trim().min(1).max(80), email: z.email().max(200), password: newPassword });

const sign = (id: string): string => jwt.sign({ id }, process.env.JWT_SECRET as string, { expiresIn: '7d' });

router.post('/register', validate(register), async (req, res) => {
  if (await User.exists({ email: req.body.email.toLowerCase() })) {
    res.status(409).json({ message: 'Email already registered' });
    return;
  }
  const base = req.body.name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/^-|-$/g, '') || 'coach';
  const unique = `${base}-${randomBytes(3).toString('hex')}`;
  const create = (slug: string) => User.create({ ...req.body, slug });
  try {
    const user = await create(base.length < 3 ? unique : base).catch((err: unknown) => {
      // The name is taken, maybe a moment ago by someone signing up at the same time.
      if (isDuplicate(err) && 'slug' in (err as { keyPattern: object }).keyPattern) return create(unique);
      throw err;
    });
    res.status(201).json({ token: sign(user.id) });
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    res.status(409).json({ message: 'Email already registered' });
  }
});

router.post('/login', validate(login), async (req, res) => {
  const user = await User.findOne({ email: req.body.email.toLowerCase() });
  const right = await bcrypt.compare(req.body.password, user?.password ?? NOBODY);
  if (!user || !right) {
    res.status(401).json({ message: 'Invalid email or password' });
    return;
  }
  res.json({ token: sign(user.id) });
});

// A test account with made-up students: no name, no email, and gone after a day. Opening one clears away the old ones.
const DEMO_HOURS = 24;
const DEMO_MAX = 200;
router.post('/demo', async (_req, res) => {
  const now = Date.now();
  await removeCoaches(await User.distinct('_id', { demoUntil: { $lte: new Date(now) } }));
  if (await User.countDocuments({ demoUntil: { $gt: new Date(now) } }) >= DEMO_MAX) {
    res.status(503).json({ message: 'Too many test accounts are open right now. Try again later, or sign up.' });
    return;
  }
  const slug = `test-${randomBytes(5).toString('hex')}`;
  const user = await User.create({
    ...sampleProfile, slug, email: `${slug}@example.com`, password: randomBytes(24).toString('base64url'), demoUntil: new Date(now + DEMO_HOURS * 3_600_000)
  });
  await fillSample(user);
  res.status(201).json({ token: sign(user.id) });
});

router.get('/me', authenticate, async (_req, res) => {
  const user = await User.findById(res.locals.userId);
  if (!user) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }
  res.json({ id: user.id, email: user.email });
});

const WRONG = 'That is not your current password';

router.put('/password', authenticate, validate(z.object({ current: z.string().max(72), next: newPassword })), async (req, res) => {
  const user = await User.findById(res.locals.userId);
  if (!user || !(await bcrypt.compare(req.body.current, user.password))) {
    res.status(403).json({ message: WRONG });
    return;
  }
  user.set({ password: req.body.next, passwordAt: new Date() });
  await user.save();
  res.json({ token: sign(user.id) });
});

router.delete('/account', authenticate, validate(z.object({ current: z.string().max(72) })), async (req, res) => {
  const user = await User.findById(res.locals.userId);
  if (!user || !(await bcrypt.compare(req.body.current, user.password))) {
    res.status(403).json({ message: WRONG });
    return;
  }
  await removeCoaches([user._id]);
  res.sendStatus(204);
});

export default router;
