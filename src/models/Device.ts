import mongoose from 'mongoose';

// A browser that shows a coach's notifications.
const deviceSchema = new mongoose.Schema({
  coach: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  endpoint: { type: String, required: true, unique: true },
  p256dh: { type: String, required: true },
  auth: { type: String, required: true },
  at: { type: Date, required: true }
});
deviceSchema.index({ coach: 1, at: -1 });

export default mongoose.model('Device', deviceSchema);
