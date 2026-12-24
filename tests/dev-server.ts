// The API with a throwaway in-memory database and one demo coach. For local work and the site's browser tests.
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import User from '../src/models/User.js';
import Booking from '../src/models/Booking.js';
import MonthlyStudent from '../src/models/MonthlyStudent.js';
import Visit from '../src/models/Visit.js';
import { localDate, ticks } from '../src/lib/slots.js';

process.env.JWT_SECRET ??= 'local-only';
process.env.CORS_ORIGIN ??= 'http://localhost:4321,http://127.0.0.1:4321';
const { app } = await import('../src/app.js');

const db = await MongoMemoryServer.create();
await mongoose.connect(db.getUri());
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
const tutor = await User.create({
  email: 'demo@example.com', password: 'demo-only-password', name: 'Demo Tutor', slug: 'demo-tutor', headline: 'Maths for school and college students',
  payInstructions: 'JazzCash or Easypaisa: 0300 0000000\nAccount name: Demo Tutor', meetingLink: 'https://meet.example.com/demo',
  sessionTypes: [{ title: 'Maths lesson', minutes: 60, price: 2500 }, { title: 'First call', minutes: 30, price: 0 }],
  windows: [1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '10:00', end: '18:00' }))
});

// A month of made-up students, so the screens have something to show. Times are in Karachi, five hours ahead of UTC.
const DAY = 86_400_000;
const at = (days: number, hour: number) => Date.parse(`${localDate('Asia/Karachi', Date.now() + days * DAY)}T00:00:00Z`) + (hour - 5) * 3_600_000;
const lessons: [string, string, number, number][] = [
  ['Sam Rehman', 'sent', 1, 15], ['Hira Malik', 'confirmed', 1, 11], ['Omar Farooq', 'confirmed', 2, 12], ['Zain Ali', 'held', 2, 16],
  ['Mina Shah', 'confirmed', 3, 10], ['Hira Malik', 'confirmed', 4, 14], ['Omar Farooq', 'confirmed', 5, 12], ['Mina Shah', 'confirmed', 6, 17],
  ...[2, 4, 5, 7, 9, 11, 13, 16].map((d, i) => [['Hira Malik', 'Omar Farooq', 'Mina Shah'][i % 3], 'confirmed', -d, 11 + (i % 5)] as [string, string, number, number])
];
await Booking.create(lessons.map(([name, status, days, hour]) => ({
  coach: tutor._id, token: `demo-${name.replace(/\W/g, '')}-${days}`, title: 'Maths lesson', minutes: 60, price: 2500, currency: 'PKR', start: new Date(at(days, hour)),
  ticks: ticks(at(days, hour), 60), status, holdUntil: status === 'held' ? new Date(at(days, hour)) : null, reference: status === 'sent' ? '4471 9203' : '',
  client: { name, email: `${name.split(' ')[0]!.toLowerCase()}@example.com`, phone: '' }
})));
const monthsAgo = (n: number) => {
  const [y, m] = localDate('Asia/Karachi', Date.now()).split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 - n)).toISOString().slice(0, 7);
};
const fees: [string, number, number[]][] = [['Bilal Ahmed', 12000, [2, 1]], ['Sana Tariq', 15000, [2, 1, 0]], ['Usman Raza', 10000, [2]]];
await MonthlyStudent.create(fees.map(([name, fee, paid]) => ({
  coach: tutor._id, name, phone: '0300 0000000', fee, currency: 'PKR', dueDay: 1, since: monthsAgo(2), paid: paid.map((n) => ({ month: monthsAgo(n), amount: fee }))
})));
await Visit.create(Array.from({ length: 30 }, (_, i) => ({ coach: tutor._id, day: localDate('Asia/Karachi', Date.now() - i * DAY), count: [6, 4, 9, 3, 7, 12, 5, 2][i % 8]! + (i < 10 ? 3 : 0) })));
const port = Number(process.env.PORT) || 5000;
app.listen(port, () => console.log(`NexusHQ API with a throwaway database on port ${port}`));
