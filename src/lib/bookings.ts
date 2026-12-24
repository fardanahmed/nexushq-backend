import { randomBytes } from 'node:crypto';
import { mongo } from 'mongoose';
import Booking from '../models/Booking.js';
import User, { type Coach } from '../models/User.js';
import { ticks } from './slots.js';

export const isDuplicate = (err: unknown): boolean => err instanceof Error && 'code' in err && err.code === 11000;

// One number, however it is written: 0300 1234567, +92 300 1234567 and 0092-300-1234567. The site makes its WhatsApp links the same way.
export const plainNumber = (phone: string): string => phone.replace(/\D/g, '').replace(/^00/, '').replace(/^0(?=3\d{9}$)/, '92');

type Lesson = Coach['sessionTypes'][number];
const lesson = (coach: Coach, type: Lesson, start: number, rest: object) => ({
  coach: coach._id, token: randomBytes(18).toString('base64url'), title: type.title, minutes: type.minutes, price: type.price,
  currency: coach.currency, start: new Date(start), ticks: ticks(start, type.minutes), ...rest
});

// Null when the coach deleted the account in the meantime: then nothing about the student may stay here.
export async function addBooking(coach: Coach, type: Lesson, start: number, rest: object) {
  const booking = await Booking.create(lesson(coach, type, start, rest));
  if (await User.exists({ _id: coach._id })) return booking;
  await booking.deleteOne();
  return null;
}

// All at once. The unique index turns away each one that is not free, and those times are the answer. Null as above.
export async function addBookings(coach: Coach, type: Lesson, starts: number[], rest: object): Promise<number[] | null> {
  const lessons = starts.map((start) => lesson(coach, type, start, rest));
  let taken: number[] = [];
  try {
    await Booking.insertMany(lessons, { ordered: false, throwOnValidationError: true });
  } catch (err) {
    const refused = err instanceof mongo.MongoBulkWriteError ? [err.writeErrors].flat() : [];
    if (!refused.length || refused.some((e) => e.code !== 11000)) throw err;
    taken = refused.map((e) => starts[e.index]!);
  }
  if (await User.exists({ _id: coach._id })) return taken;
  await Booking.deleteMany({ token: { $in: lessons.map((l) => l.token) } });
  return null;
}

// One update looks at the old status and cancels, so a payment confirmed at the same moment is not forgotten.
export const cancelBooking = (which: object) => Booking.findOneAndUpdate({ ...which, active: true }, [{
  $set: { owed: { $and: [{ $gt: ['$price', 0] }, { $in: ['$status', ['sent', 'confirmed']] }] }, status: 'cancelled', active: false, holdUntil: null }
}], { updatePipeline: true, returnDocument: 'after' });

// A payment confirmed by mistake. A hold that could run out gets its full time again. One without an end, or for a lesson that has begun, stays open.
export const reopenBooking = (which: object, holdHours: number) => {
  const now = Date.now();
  const paid = { $gt: ['$reference', ''] };
  return Booking.findOneAndUpdate({ ...which, status: 'confirmed', price: { $gt: 0 }, monthly: { $ne: true } }, [{
    $set: {
      status: { $cond: [paid, 'sent', 'held'] },
      holdUntil: { $cond: [{ $or: [paid, { $not: ['$holdUntil'] }, { $lte: ['$start', new Date(now)] }] }, null, { $min: ['$start', new Date(now + holdHours * 3_600_000)] }] }
    }
  }], { updatePipeline: true, returnDocument: 'after' });
};

// Unpaid holds run out by themselves: checked whenever a coach's bookings are read, so no timer is needed.
export const expireHolds = (coach: unknown) =>
  Booking.updateMany({ coach: coach as string, status: 'held', holdUntil: { $lte: new Date() } }, { status: 'expired', active: false });
