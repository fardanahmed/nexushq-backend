import { Router } from 'express';
import Booking from '../models/Booking.js';
import User, { isOver } from '../models/User.js';
import { expireHolds } from '../lib/bookings.js';
import { calendar, linkHash, type Lesson } from '../lib/calendar.js';

const router = Router();
const DAY = 24 * 3_600_000;

// Asked by calendar programs, which cannot sign in. The secret in the link is the only key.
router.get('/:file', async (req, res) => {
  const secret = /^([\w-]{24})\.ics$/.exec(req.params.file)?.[1];
  const coach = secret && await User.findOne({ calendar: linkHash(secret) });
  if (!coach || isOver(coach)) {
    res.sendStatus(404);
    return;
  }
  await expireHolds(coach._id);
  const now = Date.now();
  // shortcut: 5000 lessons are more than two years of six a day. Keep the ones nearest to now when a coach has more.
  const lessons = await Booking.find({ coach: coach._id, active: true, start: { $gte: new Date(now - 60 * DAY), $lte: new Date(now + 700 * DAY) } })
    .sort({ start: 1 }).limit(5000).select('title minutes start status client.name createdAt updatedAt').lean<Lesson[]>();
  res.set('Cache-Control', 'private, max-age=300').type('text/calendar').send(calendar(lessons, (b) => b.client?.name ?? '', coach.meetingLink));
});

export default router;
