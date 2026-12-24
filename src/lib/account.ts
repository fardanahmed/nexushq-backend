import User from '../models/User.js';
import Booking from '../models/Booking.js';
import MonthlyStudent from '../models/MonthlyStudent.js';
import Visit from '../models/Visit.js';

// Everything kept for these coaches. The accounts go last, so a failure half way can be tried again.
export async function removeCoaches(ids: unknown[]): Promise<void> {
  const theirs = { coach: { $in: ids as string[] } };
  await Booking.deleteMany(theirs);
  await Visit.deleteMany(theirs);
  await MonthlyStudent.deleteMany(theirs);
  await User.deleteMany({ _id: { $in: ids as string[] } });
}
