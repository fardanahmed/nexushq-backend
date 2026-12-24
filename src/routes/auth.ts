import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import Booking from '../models/Booking.js';
import MonthlyStudent from '../models/MonthlyStudent.js';
import Visit from '../models/Visit.js';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { isDuplicate } from '../lib/bookings.js';

const router = Router();

// bcrypt reads only the first 72 bytes of a password.
const login = z.object({ email: z.email(), password: z.string().min(1).max(72) });
const register = z.object({ name: z.string().trim().min(1).max(80), email: z.email(), password: z.string().min(8).max(72) });

const sign = (id: string): string => jwt.sign({ id }, process.env.JWT_SECRET as string, { expiresIn: '7d' });

router.post('/register', validate(register), async (req, res) => {
  if (await User.exists({ email: req.body.email.toLowerCase() })) {
    res.status(409).json({ message: 'Email already registered' });
    return;
  }
  const base = req.body.name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'coach';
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
  if (!user || !(await bcrypt.compare(req.body.password, user.password))) {
    res.status(401).json({ message: 'Invalid email or password' });
    return;
  }
  res.json({ token: sign(user.id) });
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

router.put('/password', authenticate, validate(z.object({ current: z.string().max(72), next: z.string().min(8).max(72) })), async (req, res) => {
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
  // The account goes last, so a failure half way can be tried again.
  await Booking.deleteMany({ coach: user._id });
  await Visit.deleteMany({ coach: user._id });
  await MonthlyStudent.deleteMany({ coach: user._id });
  await user.deleteOne();
  res.sendStatus(204);
});

export default router;
