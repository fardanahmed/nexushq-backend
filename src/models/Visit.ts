import mongoose from 'mongoose';

// How often a booking page was opened, one count per coach and day. Nothing about the visitor is kept.
const visitSchema = new mongoose.Schema({
  coach: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  day: { type: String, required: true },
  count: { type: Number, default: 0 }
});
visitSchema.index({ coach: 1, day: 1 }, { unique: true });

export default mongoose.model('Visit', visitSchema);
