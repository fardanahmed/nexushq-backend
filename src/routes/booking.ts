import { Router } from 'express';
import { z } from 'zod';
import User, { isOver, type Coach } from '../models/User.js';
import Booking from '../models/Booking.js';
import Visit from '../models/Visit.js';
import { phone, validate } from '../middleware/validate.js';
import { addBooking, cancelBooking, expireHolds, isDuplicate, plainNumber } from '../lib/bookings.js';
import { calendar } from '../lib/calendar.js';
import { tell } from '../lib/push.js';
import { localDate, openSlots } from '../lib/slots.js';

const HOUR = 3_600_000;
const NOTICE = 2 * HOUR;
const DAYS = 21;
const MAX_HOLDS = 3;
const MAX_OPEN = 10;
const GONE = 'No booking page at this address';
const TAKEN = 'That time has just been taken. Pick another one.';

export const coaches = Router();
export const bookings = Router();

coaches.param('slug', async (_req, res, next, slug: string) => {
  const coach = await User.findOne({ slug: slug.toLowerCase() });
  if (!coach || isOver(coach)) {
    res.status(404).json({ message: GONE });
    return;
  }
  res.locals.coach = coach;
  next();
});

// Payment details stay private until someone has booked.
coaches.get('/:slug', (_req, res) => {
  const c: Coach = res.locals.coach;
  res.json({ name: c.name, slug: c.slug, headline: c.headline, timeZone: c.timeZone, currency: c.currency, holdHours: c.holdHours, sessionTypes: c.sessionTypes, demo: !!c.demoUntil });
});

coaches.post('/:slug/visits', async (_req, res) => {
  const coach: Coach = res.locals.coach;
  await Visit.updateOne({ coach: coach._id, day: localDate(coach.timeZone, Date.now()) }, { $inc: { count: 1 } }, { upsert: true });
  res.sendStatus(204);
});

async function free(coach: Coach, minutes: number): Promise<number[]> {
  await expireHolds(coach._id);
  const now = Date.now();
  const live = await Booking.find({ coach: coach._id, active: true, start: { $gte: new Date(now - 24 * HOUR) } }).select('ticks');
  return openSlots({
    windows: coach.windows, daysOff: coach.daysOff, timeZone: coach.timeZone, minutes, from: localDate(coach.timeZone, now), days: DAYS,
    earliest: now + NOTICE, taken: new Set(live.flatMap((b) => b.ticks))
  });
}

coaches.get('/:slug/slots', async (req, res) => {
  const type = (res.locals.coach as Coach).sessionTypes.id(String(req.query.type));
  if (!type) {
    res.status(404).json({ message: 'This session is no longer offered' });
    return;
  }
  res.json({ slots: (await free(res.locals.coach, type.minutes)).map((t) => new Date(t).toISOString()) });
});

const isWhole = (number: string) => /^\d{10,15}$/.test(number);
const request = z.object({
  type: z.string().max(40),
  start: z.iso.datetime(),
  // Random, so nobody can guess the one of somebody else.
  request: z.uuidv4('Use a random UUID (version 4) for the request.').optional(),
  name: z.string().trim().min(1).max(80),
  email: z.union([z.literal(''), z.email('This is not a whole email address.').max(200).toLowerCase()]).default(''),
  phone: phone.default('')
}).refine((b) => b.email || b.phone, 'Add a WhatsApp number or an email, so your tutor can reach you.')
  .refine((b) => b.email || !b.phone || isWhole(plainNumber(b.phone)), { path: ['phone'], error: 'Use the whole WhatsApp number, 10 to 15 digits.' });

coaches.post('/:slug/bookings', validate(request), async (req, res) => {
  const coach: Coach = res.locals.coach;
  const type = coach.sessionTypes.id(req.body.type);
  const start = Date.parse(req.body.start);
  const { name, email, phone, request } = req.body;
  // The answer to the first try may have been lost, and then its own booking is in the way. The same student gets the link again,
  // also when the lesson was moved or cancelled since. Anyone else only hears no.
  const refuse = async (status: number, message: string) => {
    const earlier = request && await Booking.findOne({ coach: coach._id, request, 'client.email': email, 'client.phone': phone }).select('token');
    if (earlier) res.json({ token: earlier.token });
    else res.status(status).json({ message });
  };
  if (!type) {
    await refuse(404, 'This session is no longer offered');
    return;
  }
  if (!(await free(coach, type.minutes)).includes(start)) {
    await refuse(409, TAKEN);
    return;
  }
  const number = isWhole(plainNumber(phone)) ? plainNumber(phone) : '';
  const paid = type.price > 0;
  try {
    const booking = await addBooking(coach, type, start, {
      status: paid ? 'held' : 'confirmed', holdUntil: paid ? new Date(Math.min(Date.now() + coach.holdHours * HOUR, start)) : null, client: { name, email, phone }, number, request
    });
    if (!booking) {
      res.status(404).json({ message: GONE });
      return;
    }
    // Counted after saving: of requests that arrive together, on any copy of the API, the fourth always sees three others.
    // It may turn one away too many at that moment, never one too few.
    const open = await Booking.find({
      coach: coach._id, active: true, start: { $gt: new Date() }, _id: { $ne: booking._id },
      $and: [
        // The same student by email or by number. An empty one is nobody.
        { $or: [...(email ? [{ 'client.email': email }] : []), ...(number ? [{ number }] : [])] },
        { $or: [{ status: { $in: ['held', 'sent'] } }, { price: 0, monthly: { $ne: true } }] }
      ]
    }).select('status');
    const full = open.filter((b) => b.status === 'held').length >= MAX_HOLDS ? 'You already have three unpaid bookings here. Pay for one or cancel it first.'
      : open.length >= MAX_OPEN ? `You already have ten bookings here that ${coach.name} has not confirmed. Wait for an answer or cancel one first.` : '';
    if (full) {
      await booking.deleteOne();
      res.status(429).json({ message: full });
      return;
    }
    tell('booked', coach._id, booking);
    res.status(201).json({ token: booking.token });
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    await refuse(409, TAKEN);
  }
});

// The client's own page. The token in the link is the only key, so it is long and random.
bookings.param('token', async (_req, res, next, token: string) => {
  const found = await Booking.findOne({ token });
  if (found) await expireHolds(found.coach);
  const booking = found && await Booking.findById(found._id).populate<{ coach: Coach }>('coach');
  if (!booking?.coach || isOver(booking.coach)) {
    res.status(404).json({ message: 'Booking not found' });
    return;
  }
  res.locals.booking = booking;
  next();
});

bookings.get('/:token', (_req, res) => {
  const b = res.locals.booking;
  const waiting = b.status === 'held' || b.status === 'sent';
  res.json({
    title: b.title, minutes: b.minutes, price: b.price, monthly: b.monthly, currency: b.currency, start: b.start, status: b.status, holdUntil: b.holdUntil,
    reference: b.reference, client: { name: b.client.name }, coach: { name: b.coach.name, slug: b.coach.slug, timeZone: b.coach.timeZone, demo: !!b.coach.demoUntil },
    payInstructions: waiting ? b.coach.payInstructions : '', meetingLink: b.status === 'confirmed' ? b.coach.meetingLink : ''
  });
});

// For a calendar program: one event, no account needed.
bookings.get('/:token/lesson.ics', (_req, res) => {
  const b = res.locals.booking;
  if (b.status !== 'confirmed') {
    res.sendStatus(404);
    return;
  }
  res.type('text/calendar').send(calendar([b], () => b.coach.name, b.coach.meetingLink));
});

bookings.post('/:token/payment', validate(z.object({ reference: z.string().trim().min(3).max(80) })), async (req, res) => {
  const updated = await Booking.findOneAndUpdate({ _id: res.locals.booking._id, status: { $in: ['held', 'sent'] } },
    { status: 'sent', reference: req.body.reference, holdUntil: null });
  if (!updated) {
    res.status(409).json({ message: 'This booking is no longer waiting for a payment' });
    return;
  }
  // Another transaction ID for the same payment is no news.
  if (updated.status === 'held') tell('paid', updated.coach, updated);
  res.json({ status: 'sent' });
});

bookings.post('/:token/cancel', async (_req, res) => {
  const updated = await cancelBooking({ _id: res.locals.booking._id, start: { $gt: new Date() } });
  if (!updated) {
    res.status(409).json({ message: 'This booking can no longer be cancelled' });
    return;
  }
  tell('cancelled', updated.coach, updated);
  res.json({ status: 'cancelled' });
});
