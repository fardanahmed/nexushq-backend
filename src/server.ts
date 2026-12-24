import 'dotenv/config';
import mongoose from 'mongoose';
import { app } from './app.js';
import { connectDB } from './lib/db.js';

// Without a proxy in front, anyone could write a made-up address into the request and dodge the limits.
app.set('trust proxy', Number(process.env.TRUST_PROXY) || false);

const PORT: number = parseInt(process.env.PORT as string, 10) || 5000;

// Boot Sequence: Connect to the database FIRST, then open the port
connectDB().catch((error: unknown) => {
  // A silent failure is a dead API: crash if the DB (or config) is bad.
  console.error('Database connection failed:', error instanceof Error ? error.message : error);
  process.exit(1);
}).then(() => {
  console.log('MongoDB connected');
  const server = app.listen(PORT, () => {
    console.log(`Till Paid API listening on port ${PORT}`);
  });

  process.on('SIGTERM', () => {
    console.log('SIGTERM received, shutting down');
    server.close(async () => {
      await mongoose.disconnect();
      process.exit(0);
    });
  });
});
