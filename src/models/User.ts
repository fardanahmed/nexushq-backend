import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, trim: true, lowercase: true },
  password: { type: String, required: true, minlength: 8 },
  passwordAt: { type: Date },
  // Hash of the code that sets a new password. Missing on test accounts and on accounts from before there were codes.
  recovery: { type: String },
  // Hash of the secret in the link to the calendar. Missing when there is none.
  calendar: { type: String, index: { unique: true, sparse: true } },
  name: { type: String, required: true, trim: true },
  slug: { type: String, required: true, unique: true },
  headline: { type: String, default: '' },
  timeZone: { type: String, default: 'Asia/Karachi' },
  currency: { type: String, default: 'PKR' },
  payInstructions: { type: String, default: '' },
  meetingLink: { type: String, default: '' },
  holdHours: { type: Number, default: 24 },
  sessionTypes: { type: [{ title: { type: String, required: true }, minutes: { type: Number, required: true }, price: { type: Number, required: true } }], default: [] },
  windows: { type: [{ _id: false, day: { type: Number, required: true }, start: { type: String, required: true }, end: { type: String, required: true } }], default: [] },
  // Dates in the coach's own time zone, like 2027-03-23.
  daysOff: { type: [String], default: [] },
  // Set on test accounts: made-up data, open to anyone for a day.
  demoUntil: { type: Date, default: null, index: true }
}, { timestamps: true });

export const hashPassword = (password: string): Promise<string> => bcrypt.hash(password, 10);

userSchema.pre('save', async function () {
  if (this.isModified('password')) this.password = await hashPassword(this.password);
});

export const isOver = (user: { demoUntil?: Date | null }): boolean => !!user.demoUntil && user.demoUntil.getTime() <= Date.now();

const User = mongoose.model('User', userSchema);
export type Coach = InstanceType<typeof User>;
export default User;
