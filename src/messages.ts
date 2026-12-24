import 'dotenv/config';
import mongoose from 'mongoose';
import { connectDB } from './lib/db.js';
import { messages } from './lib/messages.js';

// Nobody is told when someone uses the contact form, so somebody has to look: `pnpm messages`, or `pnpm messages 30` for the last 30 days.
try {
  await connectDB();
  console.log(await messages(Number(process.argv[2]) || 7));
} catch (err) {
  // Only the kind of error: its text can name the database.
  console.error('Could not read the messages:', err instanceof Error ? err.name : 'unknown error');
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
