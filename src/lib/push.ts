import { createCipheriv, createECDH, generateKeyPairSync, hkdfSync, randomBytes, type ECDH } from 'node:crypto';
import jwt from 'jsonwebtoken';
import Device from '../models/Device.js';
import PushKey from '../models/PushKey.js';
import User from '../models/User.js';
import { isDuplicate } from './bookings.js';
import { notice, type About, type Occasion } from './notices.js';

const CURVE = 'prime256v1';
const HOUR = 3_600_000;
// Push services may write here when something is wrong. Apple refuses a made-up address.
const CONTACT = 'https://till-paid.vercel.app';

// The address comes from a stranger and this API calls it, so only the push services of Google, Mozilla, Apple and Microsoft count.
const SERVICES = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
export function pushAddress(text: string): string | null {
  const url = URL.canParse(text) && text.length <= 2000 ? new URL(text) : null;
  return url?.protocol === 'https:' && !url.port && !url.username && !url.password && SERVICES.test(url.hostname) ? url.href : null;
}

export interface Keys { p256dh: string; auth: string }
export function keysWork(keys: Keys): boolean {
  try {
    seal('', keys);
    return Buffer.from(keys.p256dh, 'base64url').length === 65 && Buffer.from(keys.auth, 'base64url').length === 16;
  } catch {
    return false;
  }
}

function freshPair(): ECDH {
  const pair = createECDH(CURVE);
  pair.generateKeys();
  return pair;
}

// RFC 8291: only the browser that subscribed can read the message, not the push service that carries it.
export function seal(text: string, keys: Keys, ours = freshPair(), salt = randomBytes(16)): Buffer {
  const theirs = Buffer.from(keys.p256dh, 'base64url');
  const hkdf = (secret: Buffer, by: Buffer, info: string | Buffer, size: number) => Buffer.from(hkdfSync('sha256', secret, by, info, size));
  const shared = hkdf(ours.computeSecret(theirs), Buffer.from(keys.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours.getPublicKey()]), 32);
  const cipher = createCipheriv('aes-128-gcm', hkdf(shared, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(shared, salt, 'Content-Encoding: nonce\0', 12));
  // Record size 4096, then the length of our key. The byte 2 ends the last record.
  return Buffer.concat([salt, Buffer.from([0, 0, 16, 0, 65]), ours.getPublicKey(), cipher.update(`${text}\x02`), cipher.final(), cipher.getAuthTag()]);
}

const ID = 'push';
export async function pushKey(): Promise<{ publicKey: string; privateKey: string }> {
  const known = await PushKey.findById(ID).lean();
  if (known) return known;
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: CURVE });
  const { x, y } = privateKey.export({ format: 'jwk' });
  const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url');
  try {
    await PushKey.create({ _id: ID, publicKey, privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }) });
  } catch (err) {
    // Another copy of the API was faster. Its key counts.
    if (!isDuplicate(err)) throw err;
  }
  return (await PushKey.findById(ID).lean())!;
}

// Apple asks not to renew these more than once an hour, and refuses one that is good for more than a day.
const signed = new Map<string, { header: string; until: number }>();
function signature(endpoint: string, key: { publicKey: string; privateKey: string }): string {
  const { origin } = new URL(endpoint);
  const name = `${origin} ${key.publicKey}`;
  const old = signed.get(name);
  if (old && old.until > Date.now()) return old.header;
  const token = jwt.sign({ aud: origin, sub: CONTACT, exp: Math.floor((Date.now() + 12 * HOUR) / 1000) }, key.privateKey, { algorithm: 'ES256', noTimestamp: true });
  const header = `vapid t=${token}, k=${key.publicKey}`;
  if (signed.size > 100) signed.clear();
  signed.set(name, { header, until: Date.now() + 6 * HOUR });
  return header;
}

async function send(occasion: Occasion, coach: unknown, about: About): Promise<void> {
  const devices = await Device.find({ coach: coach as string }).lean();
  if (!devices.length) return;
  const [key, user] = await Promise.all([pushKey(), User.findById(coach).select('timeZone')]);
  if (!user) return;
  const message = notice(occasion, about, user.timeZone);
  await Promise.all(devices.map(async (d) => {
    try {
      const { status, body } = await fetch(d.endpoint, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000), body: new Uint8Array(seal(JSON.stringify(message), d)),
        // A day in the queue of a phone that is off, then it is old news.
        headers: { Authorization: signature(d.endpoint, key), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high', Topic: message.tag }
      });
      await body?.cancel();
      if (status === 404 || status === 410) await Device.deleteOne({ endpoint: d.endpoint });
      else if (status > 299) console.error('Notification refused', new URL(d.endpoint).hostname, status);
    } catch (err) {
      console.error('Notification not sent', new URL(d.endpoint).hostname, err instanceof Error ? err.name : '');
    }
  }));
}

// Runs beside the answer: a push service that is slow or down never keeps a student waiting.
export function tell(occasion: Occasion, coach: unknown, about: About): void {
  const work = send(occasion, coach, about).catch((err) => console.error('Notification not sent', err instanceof Error ? err.name : ''));
  // Vercel stops a copy after its answer unless it is told to wait. Elsewhere this is not there and not needed.
  // shortcut: this is the one line of waitUntil in @vercel/functions, which brings 22 packages. Use the package if Vercel changes it.
  const host = globalThis as { [at: symbol]: { get?: () => { waitUntil?: (work: Promise<unknown>) => void } } | undefined };
  host[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(work);
}
