import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import User, { type Coach } from '../models/User.js';
import Booking from '../models/Booking.js';
import Visit from '../models/Visit.js';
import monthly from './monthly.js';
import push from './push.js';
import { currency, phone, readableId, validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { daysLater, localDate, STEP_MIN, ticks, toMinutes } from '../lib/slots.js';
import { linkHash } from '../lib/calendar.js';
import { addBookings, cancelBooking, expireHolds, isDuplicate, reopenBooking } from '../lib/bookings.js';

const router = Router();
router.use(authenticate);
router.use('/monthly', monthly);
router.use('/push', push);
router.param('id', readableId);

const time = z.string().regex(/^([01]\d|2[0-3]):(00|15|30|45)$/, 'Use a quarter hour, like 09:15.');
const zone = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'We do not know this time zone.');

const profile = z.object({
  name: z.string().trim().min(1).max(80),
  // Sign-up once gave out addresses that ended in a dash.
  slug: z.string().transform((s) => s.replace(/-+$/, '')).pipe(z.string().min(3).max(40).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use small letters, numbers and dashes for the page address.')),
  headline: z.string().trim().max(160),
  timeZone: zone,
  currency,
  payInstructions: z.string().trim().max(1000),
  meetingLink: z.union([z.literal(''), z.url({ protocol: /^https$/, error: 'The meeting link has to start with https://' }).max(500)]),
  holdHours: z.number().int().min(1).max(72),
  sessionTypes: z.array(z.object({
    _id: z.string().regex(/^[0-9a-f]{24}$/).optional(),
    title: z.string().trim().min(1).max(80),
    minutes: z.number().int().min(STEP_MIN).max(240).multipleOf(STEP_MIN),
    price: z.number().int().min(0).max(10_000_000)
  })).max(10),
  windows: z.array(z.object({ day: z.number().int().min(0).max(6), start: time, end: time })
    .refine((w) => toMinutes(w.start) < toMinutes(w.end), 'Your hours have to end after they start.')).max(21),
  daysOff: z.array(z.iso.date()).max(200).optional()
});

const view = (c: Coach) => ({
  name: c.name, email: c.email, slug: c.slug, headline: c.headline, timeZone: c.timeZone, currency: c.currency,
  payInstructions: c.payInstructions, meetingLink: c.meetingLink, holdHours: c.holdHours,
  sessionTypes: c.sessionTypes, windows: c.windows, daysOff: c.daysOff, demoUntil: c.demoUntil,
  hasRecovery: !!c.recovery, hasCalendar: !!c.calendar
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
  // shortcut: the 1500 bookings nearest to now on each side (three months of 16 a day), add paging when a coach has more
  const near = (which: object, order: 1 | -1) => Booking.find({ coach: res.locals.userId, ...which }).sort({ start: order }).limit(1500)
    .select('title minutes price currency start status holdUntil owed missed client reference note token monthly createdAt').lean();
  const now = new Date();
  // Money to give back is on the list however long ago the lesson was.
  const found = await Promise.all([near({ start: { $gte: now } }, 1), near({ start: { $lt: now } }, -1), near({ owed: true }, -1)]);
  const items = new Map(found.flat().map((b) => [String(b._id), { ...b, owed: !!b.owed, missed: !!b.missed }]));
  res.json({ items: [...items.values()].sort((a, b) => b.start.getTime() - a.start.getTime()) });
});

const quarter = z.iso.datetime().refine((s) => Date.parse(s) % (STEP_MIN * 60_000) === 0, 'Use a quarter hour, like 09:15.')
  .refine((s) => Math.abs(Date.parse(s) - Date.now()) < 2 * 366 * 24 * 3_600_000, 'Pick a date less than two years away.');
const TAKEN = 'You already have a lesson at that time. Pick another one.';

// A lesson the coach writes in: it may be outside opening hours, but never on top of another lesson.
router.post('/bookings', validate(z.object({
  type: z.string().max(40),
  start: quarter,
  weeks: z.number().int().min(1).max(12).default(1),
  // Days after the first one, for a student who comes several times a week. Each of them is repeated.
  days: z.array(z.number().int().min(0).max(6)).min(1).refine((d) => new Set(d).size === d.length, 'Name each day once.').default([0]),
  // Whose clock the days are counted on, for a student abroad. The coach's own when left out.
  zone: zone.optional(),
  paid: z.boolean(),
  // Covered by the student's monthly fee, so the lesson itself costs nothing.
  monthly: z.boolean().default(false),
  name: z.string().trim().min(1).max(80),
  email: z.union([z.literal(''), z.email().max(200).toLowerCase()]).default(''),
  phone: phone.default('')
})), async (req, res) => {
  const coach = await User.findById(res.locals.userId);
  const type = coach?.sessionTypes.id(req.body.type);
  if (!coach || !type) {
    res.status(404).json({ message: 'This session is no longer offered' });
    return;
  }
  await expireHolds(coach._id);
  const { start, weeks, days, zone: clock = coach.timeZone, paid, monthly: covered, name, email, phone } = req.body;
  const price = covered ? 0 : type.price;
  const first = Date.parse(start);
  const free: number[] = [];
  const taken: number[] = [];
  for (let week = 0; week < weeks; week++) {
    for (const day of days) {
      const at = daysLater(clock, first, week * 7 + day);
      // The clocks skip this time that day, so it is as good as taken.
      if (at === null) taken.push(first + (week * 7 + day) * 24 * 3_600_000);
      else free.push(at);
    }
  }
  const lost = await addBookings(coach, type, free, { price, monthly: covered, status: paid || !price ? 'confirmed' : 'held', client: { name, email, phone } });
  if (!lost) {
    res.status(404).json({ message: 'This session is no longer offered' });
    return;
  }
  if (lost.length === free.length) {
    res.status(409).json({ message: TAKEN });
    return;
  }
  res.status(201).json({ made: free.length - lost.length, taken: [...taken, ...lost].sort((a, b) => a - b).map((at) => new Date(at).toISOString()) });
});

// The link is shown once. A new one ends the old one.
router.post('/calendar', async (_req, res) => {
  const secret = randomBytes(18).toString('base64url');
  await User.updateOne({ _id: res.locals.userId }, { calendar: linkHash(secret) });
  res.status(201).json({ path: `/calendar/${secret}.ics` });
});

router.delete('/calendar', async (_req, res) => {
  await User.updateOne({ _id: res.locals.userId }, { $unset: { calendar: 1 } });
  res.sendStatus(204);
});

router.get('/visits', async (_req, res) => {
  const since = localDate('UTC', Date.now() - 31 * 24 * 3_600_000);
  res.json({ days: await Visit.find({ coach: res.locals.userId, day: { $gte: since } }).sort({ day: 1 }).select('-_id day count') });
});

const answer = (b: { status: string; note: string; missed: boolean }) => ({ status: b.status, note: b.note, missed: b.missed });

router.patch('/bookings/:id', validate(z.union([
  z.object({ action: z.enum(['confirm', 'reopen', 'cancel', 'settled']) }).strict(),
  z.object({ start: quarter }).strict(),
  z.object({ note: z.string().max(5000) }).strict(),
  z.object({ missed: z.boolean() }).strict()
])), async (req, res) => {
  const mine = { _id: req.params.id, coach: res.locals.userId };
  await expireHolds(res.locals.userId);
  if ('start' in req.body) {
    const old = await Booking.findOne({ ...mine, active: true });
    const at = Date.parse(req.body.start);
    try {
      const moved = old && await Booking.findOneAndUpdate({ ...mine, active: true }, [{
        // A missed lesson that moves is the make-up lesson.
        $set: { start: new Date(at), ticks: ticks(at, old.minutes), missed: false, holdUntil: { $cond: ['$holdUntil', { $min: ['$holdUntil', new Date(at)] }, null] } }
      }], { updatePipeline: true, returnDocument: 'after' });
      if (moved) res.json(answer(moved));
      else res.status(409).json({ message: 'This booking has changed in the meantime.' });
    } catch (err) {
      if (!isDuplicate(err)) throw err;
      res.status(409).json({ message: TAKEN });
    }
    return;
  }
  if ('missed' in req.body) {
    const { missed } = req.body;
    const booking = await Booking.findOneAndUpdate({ ...mine, status: 'confirmed', start: { $lte: new Date() } }, { missed }, { returnDocument: 'after' });
    if (booking) res.json(answer(booking));
    else res.status(409).json({ message: 'Only a confirmed lesson that has already started can be marked as missed.' });
    return;
  }
  const booking = 'note' in req.body
    ? await Booking.findOneAndUpdate(mine, { note: req.body.note }, { returnDocument: 'after' })
    : req.body.action === 'confirm'
      // holdUntil stays: it tells reopen whether this lesson could run out.
      ? await Booking.findOneAndUpdate({ ...mine, status: { $in: ['held', 'sent'] } }, { status: 'confirmed' }, { returnDocument: 'after' })
      : req.body.action === 'reopen'
        ? await reopenBooking(mine, (await User.findById(res.locals.userId).select('holdHours'))?.holdHours ?? 24)
        : req.body.action === 'settled'
          ? await Booking.findOneAndUpdate({ ...mine, owed: true }, { owed: false }, { returnDocument: 'after' })
          : await cancelBooking(mine);
  if (!booking) {
    res.status(409).json({ message: 'This booking has changed in the meantime.' });
    return;
  }
  res.json(answer(booking));
});

export default router;
