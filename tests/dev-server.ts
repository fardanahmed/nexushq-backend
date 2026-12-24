// The API with a throwaway in-memory database and one demo coach. For local work and the site's browser tests.
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import User from '../src/models/User.js';
import { fillSample, sampleProfile } from '../src/lib/sample.js';

process.env.JWT_SECRET ??= 'local-only';
process.env.CORS_ORIGIN ??= 'http://localhost:4321,http://127.0.0.1:4321';
const { app } = await import('../src/app.js');

const db = await MongoMemoryServer.create();
await mongoose.connect(db.getUri());
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
const tutor = await User.create({
  ...sampleProfile, email: 'demo@example.com', password: 'demo-only-password', name: 'Demo Tutor', slug: 'demo-tutor',
  payInstructions: 'JazzCash or Easypaisa: 0300 0000000\nAccount name: Demo Tutor'
});
await fillSample(tutor, (name, days) => `demo-${name.replace(/\W/g, '')}-${days}`);
const port = Number(process.env.PORT) || 5000;
app.listen(port, () => console.log(`NexusHQ API with a throwaway database on port ${port}`));
