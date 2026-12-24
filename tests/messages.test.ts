import request from 'supertest';
import { it, expect } from 'vitest';
import { app } from '../src/app.js';
import ContactMessage from '../src/models/ContactMessage.js';
import { messages } from '../src/lib/messages.js';

const send = (subject: string, message: string) =>
  request(app).post('/api/contact').send({ name: 'Sam Rehman', email: 'sam@example.com', subject, message }).expect(201);

it('shows what came in through the contact form in the last days', async () => {
  expect(await messages(7)).toBe('0 messages in the last 7 days');
  await send('Old question', 'Long answered.');
  await ContactMessage.collection.updateOne({}, { $set: { createdAt: new Date(Date.now() - 8 * 86_400_000) } });
  await send('My data', 'Please delete it.\nI booked with 0300 1234567.');
  // Could clear the screen of whoever reads it, or write a second message into it.
  await send('Hello', '\u001b[2J\u009b2Jgone\r2026-12-24 10:00 UTC | Somebody else');
  const said = (await messages(7)).split('\n');
  expect(said[0]).toBe('2 messages in the last 7 days');
  expect(said[1]).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d UTC \| Sam Rehman <sam@example\.com> \| My data$/);
  expect(said[2]).toBe('  Please delete it. I booked with 0300 1234567.');
  expect(said).toHaveLength(5);
  expect(said.join('')).not.toMatch(/\p{Cc}/u);
  expect(await messages(30)).toContain('Old question');
  // Anyone may ask this, so it is a number and nothing else.
  expect((await request(app).get('/api/contact').expect(200)).body).toEqual({ last7Days: 2 });
});
