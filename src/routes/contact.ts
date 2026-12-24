import { Router } from 'express';
import { z } from 'zod';
import ContactMessage from '../models/ContactMessage.js';
import { countMessages } from '../lib/messages.js';
import { validate } from '../middleware/validate.js';

const router = Router();

const schema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email().max(200),
  subject: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(5000)
});

router.post('/', validate(schema), async (req, res) => {
  await ContactMessage.create(req.body);
  res.status(201).json({ message: 'Thanks, your message has been sent.' });
});

// Tells whoever looks after the site whether there is something to read. Open to everyone, so only the number.
router.get('/', async (_req, res) => {
  res.json({ last7Days: await countMessages(7) });
});

export default router;
