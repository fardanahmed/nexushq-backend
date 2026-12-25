import mongoose from 'mongoose';

// held: waiting for the client to pay. sent: the client says they paid. confirmed: the coach has seen the money.
const STATUSES = ['held', 'sent', 'confirmed', 'cancelled', 'expired'] as const;

const bookingSchema = new mongoose.Schema({
  coach: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  token: { type: String, required: true, unique: true },
  // Made by the student's page, so that sending twice is one booking. It gives back the token, so it is never sent to anyone.
  request: { type: String, select: false },
  title: { type: String, required: true },
  minutes: { type: Number, required: true },
  price: { type: Number, required: true },
  currency: { type: String, required: true },
  monthly: { type: Boolean, default: false },
  start: { type: Date, required: true },
  ticks: { type: [Number], required: true },
  active: { type: Boolean, default: true },
  status: { type: String, enum: STATUSES, required: true },
  holdUntil: { type: Date, default: null },
  // Cancelled after the client paid or said so, and the coach has not settled it yet.
  owed: { type: Boolean, default: false },
  // The student did not come. Only the coach sees this.
  missed: { type: Boolean, default: false },
  client: { name: { type: String, required: true }, email: { type: String, default: '' }, phone: { type: String, default: '' } },
  // The student's number in one spelling, when they booked with a whole one. Only for counting their open bookings.
  number: { type: String, default: '' },
  reference: { type: String, default: '' },
  note: { type: String, default: '' }
}, { timestamps: true });

// The database refuses a second live booking that shares any quarter hour with another one.
bookingSchema.index({ coach: 1, ticks: 1 }, { unique: true, partialFilterExpression: { active: true } });
bookingSchema.index({ coach: 1, request: 1 }, { unique: true, partialFilterExpression: { request: { $type: 'string' } } });
bookingSchema.index({ coach: 1, start: -1 });
// Both are asked on every booking. Without them the database reads all lessons the coach ever had.
bookingSchema.index({ coach: 1, holdUntil: 1 }, { partialFilterExpression: { status: 'held' } });
bookingSchema.index({ coach: 1, 'client.email': 1 }, { partialFilterExpression: { active: true } });
bookingSchema.index({ coach: 1, number: 1 }, { partialFilterExpression: { active: true } });
bookingSchema.index({ coach: 1, owed: 1 }, { partialFilterExpression: { owed: true } });

export default mongoose.model('Booking', bookingSchema);
