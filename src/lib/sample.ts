// A tutor with a month of made-up students. For the test accounts on the site, local work and the browser tests.
import { randomBytes } from 'node:crypto';
import type { Coach } from '../models/User.js';
import Booking from '../models/Booking.js';
import MonthlyStudent from '../models/MonthlyStudent.js';
import Visit from '../models/Visit.js';
import { localDate, ticks } from './slots.js';

const DAY = 86_400_000;
const ZONE = 'Asia/Karachi';

export const sampleProfile = {
  name: 'Ayesha Khan', headline: 'Maths for school and college students', timeZone: ZONE,
  payInstructions: 'JazzCash or Easypaisa: 0300 0000000\nAccount name: Ayesha Khan', meetingLink: 'https://meet.example.com/maths',
  sessionTypes: [{ title: 'Maths lesson', minutes: 60, price: 2500 }, { title: 'First call', minutes: 30, price: 0 }],
  windows: [1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '10:00', end: '18:00' }))
};

// Name, status, days from today, hour in Karachi.
const lessons: [string, string, number, number][] = [
  ['Sam Rehman', 'sent', 1, 15], ['Hira Malik', 'confirmed', 1, 11], ['Omar Farooq', 'confirmed', 2, 12], ['Zain Ali', 'held', 2, 16],
  ['Mina Shah', 'confirmed', 3, 10], ['Hira Malik', 'confirmed', 4, 14], ['Omar Farooq', 'confirmed', 5, 12], ['Mina Shah', 'confirmed', 6, 17],
  // Pays by the month, and did not come the last time.
  ['Sana Tariq', 'confirmed', -10, 16], ['Sana Tariq', 'confirmed', -3, 16],
  ...[2, 4, 5, 7, 9, 11, 13, 16].map((d, i) => [['Hira Malik', 'Omar Farooq', 'Mina Shah'][i % 3], 'confirmed', -d, 11 + (i % 5)] as [string, string, number, number])
];
// Name, fee, months paid: 0 is this month, 1 the one before.
const fees: [string, number, number[]][] = [['Bilal Ahmed', 12000, [2, 1]], ['Sana Tariq', 15000, [2, 1, 0]], ['Usman Raza', 10000, [2]]];

export async function fillSample(coach: Coach, token = (_name: string, _days: number) => randomBytes(18).toString('base64url')): Promise<void> {
  const now = Date.now();
  const today = localDate(ZONE, now);
  // Karachi is five hours ahead of UTC all year.
  const at = (days: number, hour: number) => Date.parse(`${localDate(ZONE, now + days * DAY)}T00:00:00Z`) + (hour - 5) * 3_600_000;
  const month = (ago: number) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - ago)).toISOString().slice(0, 7);
  await Promise.all([
    Booking.insertMany(lessons.map(([name, status, days, hour]) => ({
      coach: coach._id, token: token(name, days), title: 'Maths lesson', minutes: 60, currency: 'PKR', start: new Date(at(days, hour)),
      ...(name === 'Sana Tariq' ? { price: 0, monthly: true, missed: days === -3 } : { price: 2500 }),
      ticks: ticks(at(days, hour), 60), status, holdUntil: status === 'held' ? new Date(at(days, hour)) : null, reference: status === 'sent' ? '4471 9203' : '',
      client: { name, email: `${name.split(' ')[0]!.toLowerCase()}@example.com`, phone: '' }
    }))),
    // No phone numbers: a reminder sent for fun must not reach a stranger.
    MonthlyStudent.insertMany(fees.map(([name, fee, paid]) => ({
      coach: coach._id, name, phone: '', fee, currency: 'PKR', dueDay: 1, since: month(2), paid: paid.map((n) => ({ month: month(n), amount: fee }))
    }))),
    Visit.insertMany(Array.from({ length: 30 }, (_, i) => ({ coach: coach._id, day: localDate(ZONE, now - i * DAY), count: [6, 4, 9, 3, 7, 12, 5, 2][i % 8]! + (i < 10 ? 3 : 0) })))
  ]);
}
