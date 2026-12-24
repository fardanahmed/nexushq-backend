import { Router } from 'express';
import { z } from 'zod';
import Device from '../models/Device.js';
import User from '../models/User.js';
import { validate } from '../middleware/validate.js';
import { keysWork, pushAddress, pushKey } from '../lib/push.js';

const router = Router();
const MAX_DEVICES = 5;

router.use(async (_req, res, next) => {
  if (await User.exists({ _id: res.locals.userId, demoUntil: { $ne: null } })) {
    res.status(403).json({ message: 'Notifications are for real accounts. Sign up to use them.' });
    return;
  }
  next();
});

router.get('/', async (_req, res) => {
  res.json({ key: (await pushKey()).publicKey });
});

const subscription = z.object({
  endpoint: z.string().refine((s) => pushAddress(s) !== null, 'This browser uses a notification service we do not know.'),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(50) }).refine(keysWork, 'The keys of this browser do not work.')
});

router.post('/', validate(z.object({ subscription })), async (req, res) => {
  const { endpoint, keys } = req.body.subscription;
  const coach = res.locals.userId;
  // A phone that two tutors share belongs to the one who is signed in now.
  const device = await Device.findOneAndUpdate({ endpoint: pushAddress(endpoint) }, { coach, p256dh: keys.p256dh, auth: keys.auth, at: new Date() }, { upsert: true, returnDocument: 'after' });
  // The password was changed, or the account deleted, while this ran.
  if (!(await User.exists({ _id: coach, passwordAt: res.locals.passwordAt }))) {
    await Device.deleteOne({ _id: device._id, coach });
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }
  const old = await Device.find({ coach }).sort({ at: -1, _id: -1 }).skip(MAX_DEVICES).select('_id');
  if (old.length) await Device.deleteMany({ _id: { $in: old } });
  res.sendStatus(204);
});

router.delete('/', validate(z.object({ endpoint: z.string().max(2000) })), async (req, res) => {
  await Device.deleteOne({ coach: res.locals.userId, endpoint: pushAddress(req.body.endpoint) ?? '' });
  res.sendStatus(204);
});

export default router;
