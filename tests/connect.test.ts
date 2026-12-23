import mongoose from 'mongoose';
import request from 'supertest';
import { expect, it } from 'vitest';
import app from '../src/app.js';

it('connects by itself on the first requests, and recovers after a failed connection', async () => {
  const { host, port } = mongoose.connection;
  await mongoose.disconnect();

  delete process.env.MONGODB_URI;
  expect((await request(app).get('/api/coaches/nobody')).status).toBe(500);
  expect((await request(app).get('/api/health')).status).toBe(200);

  process.env.MONGODB_URI = 'not-a-database-address';
  expect((await request(app).get('/api/coaches/nobody')).status).toBe(500);

  process.env.MONGODB_URI = `mongodb://${host}:${port}/`;
  const first = await Promise.all([1, 2, 3].map(() => request(app).get('/api/coaches/nobody')));
  expect(first.map((r) => r.status)).toEqual([404, 404, 404]);
});
