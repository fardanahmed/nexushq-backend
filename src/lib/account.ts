import User from '../models/User.js';
import Booking from '../models/Booking.js';
import Device from '../models/Device.js';
import MonthlyStudent from '../models/MonthlyStudent.js';
import Visit from '../models/Visit.js';

// Everything kept for these coaches. The accounts go after the rest, so a failure half way can be tried again.
export async function removeCoaches(ids: unknown[]): Promise<void> {
  const theirs = { coach: { $in: ids as string[] } };
  const clear = () => Promise.all([Booking.deleteMany(theirs), Visit.deleteMany(theirs), MonthlyStudent.deleteMany(theirs), Device.deleteMany(theirs)]);
  await clear();
  await User.deleteMany({ _id: { $in: ids as string[] } });
  // Once more, for whatever was written while the account still existed.
  await clear();
}
