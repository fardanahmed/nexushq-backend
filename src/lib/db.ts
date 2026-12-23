import mongoose from 'mongoose';

let connecting: Promise<unknown> | undefined;

// Connects on the first request that needs data. On a serverless host nothing runs before that.
export const connectDB = async (): Promise<void> => {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) return;
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is missing');
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is missing');
  // Requests that arrive together share one attempt; the next request after a failed one tries again.
  connecting ??= mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 }).finally(() => { connecting = undefined; });
  await connecting;
};
