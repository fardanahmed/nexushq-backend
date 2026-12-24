import net from 'node:net';
import mongoose from 'mongoose';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import app from '../src/app.js';

it('gives an answer when the database is gone or hangs, and recovers by itself', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { host, port } = mongoose.connection;
  await mongoose.disconnect();

  // Stands between the API and the database, and can stop passing things on.
  let line: 'open' | 'cut' | 'hangs' = 'open';
  const sockets = new Set<net.Socket>();
  const cutAll = () => sockets.forEach((s) => s.destroy());
  const between = net.createServer((client) => {
    const db = net.connect(port, host);
    for (const [from, to] of [[client, db], [db, client]] as const) {
      sockets.add(from);
      from.on('error', () => undefined).on('close', () => { sockets.delete(from); to.destroy(); });
      from.on('data', (data) => { if (line === 'open') to.write(data); });
    }
    if (line === 'cut') client.destroy();
  }).unref();
  await new Promise<void>((done) => between.listen(0, '127.0.0.1', done));
  process.env.MONGODB_URI = `mongodb://127.0.0.1:${(between.address() as net.AddressInfo).port}/?directConnection=true`;

  const ready = () => request(app).get('/api/ready');
  const page = () => request(app).get('/api/coaches/nobody');
  await ready().expect(204);
  await page().expect(404);

  line = 'cut';
  cutAll();
  const [gone, notReady] = await Promise.all([page(), ready()]);
  expect([gone.status, notReady.status]).toEqual([503, 503]);
  expect(gone.body.message).toMatch(/Try again in a minute/);

  line = 'open';
  await vi.waitFor(() => page().expect(404), { timeout: 15_000, interval: 200 });

  line = 'hangs';
  const started = Date.now();
  const [stuck, stuckReady] = await Promise.all([page(), ready()]);
  expect([stuck.status, stuckReady.status]).toEqual([503, 503]);
  expect(Date.now() - started).toBeLessThan(25_000);

  line = 'open';
  cutAll();
  await vi.waitFor(() => page().expect(404), { timeout: 15_000, interval: 200 });
  vi.restoreAllMocks();
}, 80_000);
