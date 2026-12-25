import type { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';

export const notFound = (_req: Request, res: Response): void => {
  res.status(404).json({ message: 'Not found' });
};

// The database is away, slow or not answering at all.
const isAway = (err: unknown): boolean =>
  err instanceof mongoose.Error.MongooseServerSelectionError || err instanceof mongoose.mongo.MongoNetworkError ||
  err instanceof mongoose.mongo.MongoServerSelectionError || (err instanceof Error && err.name === 'MongoWaitQueueTimeoutError') ||
  // The driver passes these two on as the socket gave them: the line was closed a moment ago.
  (err instanceof Error && 'code' in err && (err.code === 'EPIPE' || err.code === 'ECONNRESET'));

// Central error handler: log server-side, never leak stack traces to the client.
export const errorHandler = (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
  const status = typeof err === 'object' && err && 'status' in err && typeof err.status === 'number' ? err.status : isAway(err) ? 503 : 500;
  // A request that cannot be read is not our fault, and its error carries the whole body, passwords included.
  if (status >= 500) console.error(err);
  res.status(status).json({ message: status < 500 ? 'Bad request' : 'Something went wrong on our side. Try again in a minute.' });
};
