import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import User, { isOver } from '../models/User.js';

export const authenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const header = req.headers.authorization;
  let payload: { id: string; iat: number; since?: number };
  try {
    if (!header?.startsWith('Bearer ')) throw new Error('missing token');
    payload = jwt.verify(header.slice(7), process.env.JWT_SECRET as string) as typeof payload;
  } catch {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }
  // A changed password signs every other device out, and a deleted account stops working at once.
  const user = await User.findById(payload.id).select('passwordAt demoUntil');
  const since = user?.passwordAt?.getTime() ?? 0;
  // Tokens from before 24 December 2026 do not say which password they belong to. The last of them ends a week later.
  const right = payload.since === undefined ? payload.iat >= Math.floor(since / 1000) : payload.since === since;
  if (!user || isOver(user) || !right) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }
  res.locals.userId = payload.id;
  res.locals.passwordAt = user.passwordAt ?? null;
  next();
};
