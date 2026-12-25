import 'dotenv/config';
import mongoose from 'mongoose';
import { app } from './app.js';
import { connectDB } from './lib/db.js';

// Without a proxy in front, anyone could write a made-up address into the request and dodge the limits.
app.set('trust proxy', Number(process.env.TRUST_PROXY) || false);

const PORT = Number(process.env.PORT) || 5000;

// The database first, then the port. A server that starts without one looks alive and answers nothing.
connectDB().catch((error: unknown) => {
  console.error('Database connection failed:', error instanceof Error ? error.message : error);
  process.exit(1);
}).then(() => {
  console.log('MongoDB connected');
  const server = app.listen(PORT, () => {
    console.log(`NexusHQ API listening on port ${PORT}`);
  });

  process.on('SIGTERM', () => {
    console.log('SIGTERM received, shutting down');
    server.close(async () => {
      await mongoose.disconnect();
      process.exit(0);
    });
  });
});
