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

// For router.param: an id the database could not read is an id nobody has.
export const readableId = (req: Request, res: Response, next: NextFunction, id: string): void => {
  if (isValidObjectId(id)) next();
  else notFound(req, res);
};
