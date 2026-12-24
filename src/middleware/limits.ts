import { rateLimit } from 'express-rate-limit';
import type { Request } from 'express';

// shortcut: counts are kept in memory, so each running copy of the API counts on its own. Move them to a shared store if abuse shows up.
const common = { windowMs: 15 * 60 * 1000, standardHeaders: true, legacyHeaders: false, message: { message: 'Too many tries. Wait 15 minutes, then try again.' } };

export const perAddress = (limit: number, skip = (_req: Request) => false) => rateLimit({ ...common, limit, skip });

// Wrong tries at one account, whatever address they come from. Comes after validate, which keeps the email short.
export const perEmail = (limit: number) => rateLimit({ ...common, limit, skipSuccessfulRequests: true, keyGenerator: (req) => req.body.email.toLowerCase() });
