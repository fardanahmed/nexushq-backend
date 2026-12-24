import mongoose from 'mongoose';

// One document for the whole API. Browsers are tied to this key, so it is made once and never changes.
const pushKeySchema = new mongoose.Schema({
  _id: { type: String, required: true },
  publicKey: { type: String, required: true },
  privateKey: { type: String, required: true }
});

export default mongoose.model('PushKey', pushKeySchema);
