import { Router } from 'express';
import { z } from 'zod';
import User from '../models/User.js';
import MonthlyStudent from '../models/MonthlyStudent.js';
import { currency, readableId, validate } from '../middleware/validate.js';

// Mounted under /api/coach, which has already checked who is signed in.
const router = Router();
router.param('id', readableId);

const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/, 'use a month, like 2027-01');
const phone = z.string().trim().max(30).regex(/^[+\d ()-]*$/, 'use numbers only');
const student = z.object({
  name: z.string().trim().min(1).max(80),
  phone: phone.default(''),
  fee: z.number().int().min(1).max(10_000_000),
  // Every month has a 28th.
  dueDay: z.number().int().min(1).max(28)
});
const GONE = 'This student is no longer on your list. Reload the page to see the change.';
const LIMIT = 200;
// Students who stopped stay on the list for their payments.
const LISTED = 1000;

router.get('/', async (_req, res) => {
  res.json({ items: await MonthlyStudent.find({ coach: res.locals.userId }).sort({ ended: 1, name: 1 }).limit(LISTED).select('name phone fee currency dueDay since ended paid') });
});

router.post('/', validate(student.extend({ since: month, currency: currency.optional() })), async (req, res) => {
  const coach = await User.findById(res.locals.userId);
  if (!coach) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }
  if (await MonthlyStudent.countDocuments({ coach: coach._id, ended: false }) >= LIMIT) {
    res.status(409).json({ message: `You can keep up to ${LIMIT} monthly students.` });
    return;
  }
  res.status(201).json(await MonthlyStudent.create({ currency: coach.currency, ...req.body, coach: coach._id }));
});

router.patch('/:id', validate(z.union([
  student.extend({ phone: phone.optional() }).strict(),
  z.object({ month, paid: z.boolean() }).strict(),
  z.object({ ended: z.literal(true) }).strict()
])), async (req, res) => {
  const mine = { _id: req.params.id, coach: res.locals.userId, ended: false };
  const found = await MonthlyStudent.findOne(mine);
  if (!found) {
    res.status(409).json({ message: GONE });
    return;
  }
  if ('month' in req.body) {
    const { month: m, paid } = req.body;
    if (m < found.since) {
      res.status(400).json({ message: 'That month is before the student started' });
      return;
    }
    // The condition makes a second press, or a second phone, change nothing.
    await MonthlyStudent.updateOne(
      paid ? { ...mine, 'paid.month': { $ne: m } } : mine,
      paid ? { $push: { paid: { month: m, amount: found.fee } } } : { $pull: { paid: { month: m } } }
    );
  } else {
    await MonthlyStudent.updateOne(mine, req.body);
  }
  res.json(await MonthlyStudent.findOne({ _id: found._id, coach: res.locals.userId }));
});

export default router;
