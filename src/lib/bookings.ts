import Booking from '../models/Booking.js';

export const isDuplicate = (err: unknown): boolean => err instanceof Error && 'code' in err && err.code === 11000;

// Unpaid holds run out by themselves: checked whenever a coach's bookings are read, so no timer is needed.
export const expireHolds = (coach: unknown) =>
  Booking.updateMany({ coach: coach as string, status: 'held', holdUntil: { $lte: new Date() } }, { status: 'expired', active: false });
