import type { Request, Response, NextFunction } from 'express';
import { isValidObjectId } from 'mongoose';
import { z, type ZodType } from 'zod';
import { notFound } from './errors.js';

// Validates req.body against a zod schema and replaces it with the parsed value.
export const validate = (schema: ZodType) => (req: Request, res: Response, next: NextFunction): void => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ message: result.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; ') });
    return;
  }
  req.body = result.data;
  next();
};

export const currency = z.string().regex(/^[A-Z]{3}$/, 'use three letters, like PKR');

// People type digits on an Urdu or Arabic keyboard, and a number copied from phone contacts has invisible marks around it.
const typed = (phone: string): string => phone
  .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) & 15))
  .replace(/\p{Cf}/gu, '').replace(/\p{Pd}/gu, '-').replace(/[.\s]/g, ' ');

export const phone = z.string().overwrite(typed).trim().max(30).regex(/^[+\d ()-]*$/, 'use numbers only');

// For router.param: an id the database could not read is an id nobody has.
export const readableId = (req: Request, res: Response, next: NextFunction, id: string): void => {
  if (isValidObjectId(id)) next();
  else notFound(req, res);
};
