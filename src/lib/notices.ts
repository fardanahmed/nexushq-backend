// The words of every notification. They show on a locked screen: no phone, no email, no transaction ID.
const TITLES = { booked: 'New booking', paid: 'Payment to check', cancelled: 'Lesson cancelled' };
export type Occasion = keyof typeof TITLES;
export interface About { id: string; start: Date; title: string; client?: { name: string } | null }

// Written by strangers: one line, and unable to turn the text around it.
export const oneLine = (text: string): string =>
  text.replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();

const MAX = 45;
function plain(text: string): string {
  const line = [...oneLine(text)];
  const short = line.length > MAX ? `${line.slice(0, MAX - 1).join('')}…` : line.join('');
  // Keeps a name written from right to left in its own place.
  return /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(short) ? `\u2068${short}\u2069` : short;
}

function when(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).formatToParts(at);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} ${p.dayPeriod!.toLowerCase()}`;
}

export const notice = (occasion: Occasion, b: About, timeZone: string) => ({
  title: TITLES[occasion],
  body: `${plain(b.client?.name ?? '')}, ${plain(b.title)}, ${when(b.start, timeZone)}`,
  url: '/app/#today',
  // A second message about the same lesson takes the place of the first.
  tag: b.id
});
