import { Router } from 'express';
import { z } from 'zod';
import User, { type Coach } from '../models/User.js';
import Booking from '../models/Booking.js';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { STEP_MIN, toMinutes } from '../lib/slots.js';
import { expireHolds, isDuplicate } from '../lib/bookings.js';

const router = Router();
router.use(authenticate);

const time = z.string().regex(/^([01]\d|2[0-3]):(00|15|30|45)$/, 'use a quarter hour, like 09:15');
const zone = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'unknown time zone');

const profile = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z.string().min(3).max(40).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use small letters, numbers and dashes'),
  headline: z.string().trim().max(160),
  timeZone: zone,
  currency: z.string().regex(/^[A-Z]{3}$/, 'use three letters, like PKR'),
  payInstructions: z.string().trim().max(1000),
  meetingLink: z.union([z.literal(''), z.url({ protocol: /^https$/ }).max(500)]),
  holdHours: z.number().int().min(1).max(72),
  sessionTypes: z.array(z.object({
    _id: z.string().regex(/^[0-9a-f]{24}$/).optional(),
    title: z.string().trim().min(1).max(80),
    minutes: z.number().int().min(STEP_MIN).max(240).multipleOf(STEP_MIN),
    price: z.number().int().min(0).max(10_000_000)
  })).max(10),
  windows: z.array(z.object({ day: z.number().int().min(0).max(6), start: time, end: time })
    .refine((w) => toMinutes(w.start) < toMinutes(w.end), 'must end after it starts')).max(21)
});

const view = (c: Coach) => ({
  name: c.name, email: c.email, slug: c.slug, headline: c.headline, timeZone: c.timeZone, currency: c.currency,
  payInstructions: c.payInstructions, meetingLink: c.meetingLink, holdHours: c.holdHours,
  sessionTypes: c.sessionTypes, windows: c.windows
});

router.get('/profile', async (_req, res) => {
  const coach = await User.findById(res.locals.userId);
  if (!coach) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }
  res.json(view(coach));
});

router.put('/profile', validate(profile), async (req, res) => {
  const coach = await User.findById(res.locals.userId);
  if (!coach) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }
  coach.set(req.body);
  try {
    await coach.save();
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    res.status(409).json({ message: 'That page address is taken. Try another one.' });
    return;
  }
  res.json(view(coach));
});

router.get('/bookings', async (_req, res) => {
  await expireHolds(res.locals.userId);
  // shortcut: the newest 500 bookings, add paging when a coach has more
  const items = await Booking.find({ coach: res.locals.userId }).sort({ start: -1 }).limit(500)
    .select('title minutes price currency start status holdUntil client reference note token');
  res.json({ items });
});

router.patch('/bookings/:id', validate(z.union([
  z.object({ action: z.enum(['confirm', 'cancel']) }).strict(),
  z.object({ note: z.string().max(5000) }).strict()
])), async (req, res) => {
  const mine = { _id: req.params.id, coach: res.locals.userId };
  await expireHolds(res.locals.userId);
  const booking = 'note' in req.body
    ? await Booking.findOneAndUpdate(mine, { note: req.body.note }, { returnDocument: 'after' })
    : req.body.action === 'confirm'
      ? await Booking.findOneAndUpdate({ ...mine, status: { $in: ['held', 'sent'] } }, { status: 'confirmed', holdUntil: null }, { returnDocument: 'after' })
      : await Booking.findOneAndUpdate({ ...mine, active: true }, { status: 'cancelled', active: false, holdUntil: null }, { returnDocument: 'after' });
  if (!booking) {
    res.status(409).json({ message: 'This booking has changed. Reload the page to see it.' });
    return;
  }
  res.json({ status: booking.status, note: booking.note });
});

export default router;
