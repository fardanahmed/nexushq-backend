import type { Request, Response, NextFunction } from 'express';
import { isValidObjectId } from 'mongoose';
import { z, type ZodType } from 'zod';
import { notFound } from './errors.js';

// Our own messages are whole sentences for the person at the form. The library's are for a programmer and need the field.
const library = z.locales.en().localeError;
const named: z.core.$ZodErrorMap = (issue) => {
  const said = library(issue);
  return `${[...(issue.path ?? []), ''].join('.').slice(0, -1) || 'body'}: ${typeof said === 'string' ? said : said?.message}.`;
};

// Validates req.body against a zod schema and replaces it with the parsed value.
export const validate = (schema: ZodType) => (req: Request, res: Response, next: NextFunction): void => {
  const result = schema.safeParse(req.body, { error: named });
  if (!result.success) {
    res.status(400).json({ message: result.error.issues.map((i) => i.message).join(' ') });
    return;
  }
  req.body = result.data;
  next();
};

export const currency = z.string().regex(/^[A-Z]{3}$/, 'Use three letters for the currency, like PKR.');

// People type digits on an Urdu or Arabic keyboard, and a number copied from phone contacts has invisible marks around it.
const typed = (phone: string): string => phone
  .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) & 15))
  .replace(/\p{Cf}/gu, '').replace(/\p{Pd}/gu, '-').replace(/[.\s]/g, ' ');

export const phone = z.string().overwrite(typed).trim().max(30).regex(/^[+\d ()-]*$/, 'Use numbers only.');

// For router.param: an id the database could not read is an id nobody has.
export const readableId = (req: Request, res: Response, next: NextFunction, id: string): void => {
  if (isValidObjectId(id)) next();
  else notFound(req, res);
};
