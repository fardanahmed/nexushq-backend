import express from 'express';
import type { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import content from './routes/content.js';
import contact from './routes/contact.js';
import waitlist from './routes/waitlist.js';
import auth from './routes/auth.js';
import coach from './routes/coach.js';
import { bookings, coaches } from './routes/booking.js';
import { notFound, errorHandler } from './middleware/errors.js';

export const app = express();

const origins = (process.env.CORS_ORIGIN || 'http://localhost:4321').split(',').map((o) => o.trim());
const browse = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false,
  // The website's server asks for a coach's page on behalf of every visitor, so all of them would share one limit.
  skip: (req) => req.method === 'GET' && /^\/api\/coaches\/[^/?]+$/.test(req.originalUrl)
});
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

// One proxy in front in production, so the rate limit sees the visitor's address and not the proxy's.
app.set('trust proxy', 1);

app.use(helmet());
app.use(cors({ origin: origins }));
app.use(express.json({ limit: '50kb' }));

app.get('/api/health', (_req: Request, res: Response): void => {
  res.status(200).json({
    status: 'success',
    message: 'NexusHQ Backend Engine is online (TypeScript Edition).',
    timestamp: new Date().toISOString()
  });
});

app.use('/api', content);
app.use('/api/coach', coach);
app.use('/api/coaches', browse, coaches);
app.use('/api/bookings', browse, bookings);
app.use('/api/contact', limiter, contact);
app.use('/api/waitlist', limiter, waitlist);
app.use('/api/auth', limiter, auth);

app.use(notFound);
app.use(errorHandler);
