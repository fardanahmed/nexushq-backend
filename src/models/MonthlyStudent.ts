import mongoose from 'mongoose';

// A student who pays by the month. Months are written like 2027-01, in the coach's own time zone.
const monthlySchema = new mongoose.Schema({
  coach: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true },
  phone: { type: String, default: '' },
  fee: { type: Number, required: true },
  currency: { type: String, required: true },
  dueDay: { type: Number, required: true },
  since: { type: String, required: true },
  ended: { type: Boolean, default: false },
  // The amount is kept with the month, so a new fee does not rewrite what was paid before.
  paid: { type: [{ _id: false, month: { type: String, required: true }, amount: { type: Number, required: true } }], default: [] }
}, { timestamps: true });

export default mongoose.model('MonthlyStudent', monthlySchema);
