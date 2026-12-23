// The API with a throwaway in-memory database and one demo coach. For local work and the site's browser tests.
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import User from '../src/models/User.js';

process.env.JWT_SECRET ??= 'local-only';
process.env.CORS_ORIGIN ??= 'http://localhost:4321,http://127.0.0.1:4321';
const { app } = await import('../src/app.js');

const db = await MongoMemoryServer.create();
await mongoose.connect(db.getUri());
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
await User.create({
  email: 'demo@example.com', password: 'demo-only-password', name: 'Demo Tutor', slug: 'demo-tutor', headline: 'Maths for school and college students',
  payInstructions: 'JazzCash or Easypaisa: 0300 0000000\nAccount name: Demo Tutor', meetingLink: 'https://meet.example.com/demo',
  sessionTypes: [{ title: 'Maths lesson', minutes: 60, price: 2500 }, { title: 'First call', minutes: 30, price: 0 }],
  windows: [1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '10:00', end: '18:00' }))
});
const port = Number(process.env.PORT) || 5000;
app.listen(port, () => console.log(`NexusHQ API with a throwaway database on port ${port}`));
