import ContactMessage from '../models/ContactMessage.js';
import { oneLine } from './notices.js';

const since = (days: number) => ({ createdAt: { $gte: new Date(Date.now() - days * 86_400_000) } });

export const countMessages = (days: number) => ContactMessage.countDocuments(since(days));

// What came in through the contact form, oldest first. Written by strangers, so each text becomes one harmless line.
export async function messages(days: number): Promise<string> {
  const found = await ContactMessage.find(since(days)).sort({ createdAt: 1 });
  return [
    `${found.length} messages in the last ${days} days`,
    ...found.flatMap((m) => [
      `${m.createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC | ${oneLine(m.name)} <${oneLine(m.email)}> | ${oneLine(m.subject)}`,
      `  ${oneLine(m.message)}`
    ])
  ].join('\n');
}
