import express from 'express';
import type { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import mongoose from 'mongoose';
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
const perAddress = (limit: number, skip = (_req: Request) => false) =>
  rateLimit({ windowMs: 15 * 60 * 1000, limit, skip, standardHeaders: true, legacyHeaders: false, message: tooMany });
// The website's server asks for a coach's page on behalf of every visitor, so all of them would share one limit.
const browse = perAddress(300, (req) => req.method === 'GET' && /^\/api\/coaches\/[^/?]+$/.test(req.originalUrl));
const limiter = perAddress(30);

// One proxy in front on Vercel, so the rate limit sees the visitor's address and not the proxy's. server.ts sets its own.
app.set('trust proxy', 1);

app.use(helmet());
app.use(cors({ origin: origins }));
// The answers are personal. A browser may keep one, but asks each time whether it is still right.
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'private, no-cache');
  next();
});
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
app.get('/api/ready', async (_req, res) => {
  await mongoose.connection.db!.admin().ping();
  res.sendStatus(204);
});
// An open app asks a few times a minute. This stops one account from filling the database.
app.use('/api/coach', perAddress(600), coach);
// One person must not be able to take all the times of a coach.
app.post('/api/coaches/:slug/bookings', perAddress(30));
app.use('/api/coaches', browse, coaches);
app.use('/api/bookings', browse, bookings);
app.use('/api/contact', limiter, contact);
// Every test account writes about fifty records, so one visitor gets only a few.
app.use('/api/auth/demo', perAddress(5));
app.use('/api/auth', limiter, auth);

app.use(notFound);
app.use(errorHandler);

// index.js hands this to Vercel.
export default app;
