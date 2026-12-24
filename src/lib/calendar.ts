import { createHash } from 'node:crypto';
import { oneLine } from './notices.js';

// The link holds 144 random bits, so a fast hash is enough.
export const linkHash = (secret: string): string => createHash('sha256').update(secret).digest('hex');

export interface Lesson { _id: unknown; title: string; minutes: number; start: Date; status: string; client?: { name: string } | null; createdAt: Date; updatedAt: Date }

const time = (at: Date) => at.toISOString().replace(/[-:]|\.\d+/g, '');
const text = (s: string) => oneLine(s).replace(/[\\;,]/g, '\\$&');

// RFC 5545: at most 75 bytes in a line, and the next one starts with a space. No letter is cut in half.
function fold(line: string): string {
  let out = '';
  let size = 0;
  for (const letter of line) {
    const bytes = Buffer.byteLength(letter);
    if (size + bytes > 75) {
      out += '\r\n ';
      size = 1;
    }
    out += letter;
    size += bytes;
  }
  return out;
}

export function calendar(lessons: Lesson[], who: (b: Lesson) => string, link: string): string {
  const events = lessons.flatMap((b) => [
    'BEGIN:VEVENT',
    // The old name stays: with a new id every lesson would stand twice in the calendars that have it already.
    `UID:${b._id}@nexushq.tech`,
    `DTSTAMP:${time(b.updatedAt)}`,
    // Has to grow with every change. The seconds from the first save to the last one do.
    `SEQUENCE:${Math.max(0, Math.floor((b.updatedAt.getTime() - b.createdAt.getTime()) / 1000))}`,
    `DTSTART:${time(b.start)}`,
    `DTEND:${time(new Date(b.start.getTime() + b.minutes * 60_000))}`,
    `SUMMARY:${text(who(b))}\\, ${text(b.title)}`,
    ...(link ? [`DESCRIPTION:${text(link)}`] : []),
    `STATUS:${b.status === 'confirmed' ? 'CONFIRMED' : 'TENTATIVE'}`,
    'END:VEVENT'
  ]);
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Till Paid//Lessons//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Till Paid', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
    // Every time here is in UTC. This part is for a calendar without lessons: the format does not allow an empty one.
    'BEGIN:VTIMEZONE', 'TZID:UTC', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0000', 'END:STANDARD', 'END:VTIMEZONE',
    ...events, 'END:VCALENDAR', ''
  ].map(fold).join('\r\n');
}
