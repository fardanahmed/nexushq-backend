// The API with a throwaway in-memory database and one demo coach. For local work and the site's browser tests.
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import User from '../src/models/User.js';
import { fillSample, sampleProfile } from '../src/lib/sample.js';

process.env.JWT_SECRET ??= 'local-only';
process.env.CORS_ORIGIN ??= 'http://localhost:4321,http://127.0.0.1:4321';
const { app } = await import('../src/app.js');

const port = Number(process.env.PORT) || 5000;
// Playwright kills this server, so it can't tidy up at the end. One folder that is emptied at the start, not 200 MB more after each run.
const dbPath = `node_modules/.cache/dev-database-${port}`;
rmSync(dbPath, { recursive: true, force: true });
mkdirSync(dbPath, { recursive: true });
const db = await MongoMemoryServer.create({ instance: { dbPath } });
await mongoose.connect(db.getUri());
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
const tutor = await User.create({
  ...sampleProfile, email: 'demo@example.com', password: 'demo-only-password', name: 'Demo Tutor', slug: 'demo-tutor',
  payInstructions: 'JazzCash or Easypaisa: 0300 0000000\nAccount name: Demo Tutor'
});
await fillSample(tutor, (name, days) => `demo-${name.replace(/\W/g, '')}-${days}`);
// Every request seems to come from another address: one run of the site's browser tests signs in more often than the limits allow.
let n = 0;
createServer((req, res) => {
  req.headers['x-forwarded-for'] = `10.0.${(n >> 8) & 255}.${n++ & 255}`;
  app(req, res);
}).listen(port, () => console.log(`NexusHQ API with a throwaway database on port ${port}`));
