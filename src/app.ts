import express from 'express';
import type { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import contact from './routes/contact.js';
import auth from './routes/auth.js';
import coach from './routes/coach.js';
import { bookings, coaches } from './routes/booking.js';
import { connectDB } from './lib/db.js';
import { notFound, errorHandler } from './middleware/errors.js';

export const app = express();

const origins = (process.env.CORS_ORIGIN || 'http://localhost:4321').split(',').map((o) => o.trim());
// shortcut: counts are kept in memory, so each running copy of the API counts on its own. Move them to a shared store if abuse shows up.
const tooMany = { message: 'Too many tries. Wait 15 minutes, then try again.' };
const browse = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false, message: tooMany,
  // The website's server asks for a coach's page on behalf of every visitor, so all of them would share one limit.
  skip: (req) => req.method === 'GET' && /^\/api\/coaches\/[^/?]+$/.test(req.originalUrl)
});
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: tooMany });
// An open app asks a few times a minute. This stops one account from filling the database.
const signedIn = rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: true, legacyHeaders: false, message: tooMany });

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

app.use('/api', async (_req, _res, next) => {
  await connectDB();
  next();
});

// The site calls this when a form opens, so the database is awake by the time someone presses the button.
app.get('/api/ready', (_req, res) => { res.sendStatus(204); });
app.use('/api/coach', signedIn, coach);
app.use('/api/coaches', browse, coaches);
app.use('/api/bookings', browse, bookings);
app.use('/api/contact', limiter, contact);
// Every test account writes about fifty records, so one visitor gets only a few.
app.use('/api/auth/demo', rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, message: tooMany }));
app.use('/api/auth', limiter, auth);

app.use(notFound);
app.use(errorHandler);

// index.js hands this to Vercel.
export default app;
