// Times are stored in UTC. A coach's opening hours are wall-clock times in the coach's own time zone.
export const STEP_MIN = 15;
const MIN = 60_000;

export interface OpenWindow { day: number; start: string; end: string }

const formats = new Map<string, Intl.DateTimeFormat>();
function wallClock(timeZone: string, at: number): number {
  let f = formats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    });
    formats.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute);
}

// Null when the clocks skip that time (the hour lost when summer time starts).
export function toUtc(timeZone: string, date: string, minutes: number): number | null {
  const wall = Date.parse(`${date}T00:00:00Z`) + minutes * MIN;
  const guess = wall - (wallClock(timeZone, wall) - wall);
  const at = wall - (wallClock(timeZone, guess) - guess);
  return wallClock(timeZone, at) === wall ? at : null;
}

export const toMinutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export const localDate = (timeZone: string, at: number): string => new Date(wallClock(timeZone, at)).toISOString().slice(0, 10);

// The quarter hours a session covers. A unique index on these makes double booking impossible.
export const ticks = (start: number, minutes: number): number[] =>
  Array.from({ length: minutes / STEP_MIN }, (_, i) => start / (STEP_MIN * MIN) + i);

// The same wall-clock time some weeks later, also when the clocks change in between.
export function weeksLater(timeZone: string, at: number, weeks: number): number | null {
  // When the clocks go back, one wall-clock time is two moments. The first lesson is the one that was picked.
  if (!weeks) return at;
  const wall = wallClock(timeZone, at) + weeks * 7 * 24 * 60 * MIN;
  return toUtc(timeZone, new Date(wall).toISOString().slice(0, 10), (wall / MIN) % (24 * 60));
}

export function openSlots(o: {
  windows: OpenWindow[]; daysOff?: string[]; timeZone: string; minutes: number; from: string; days: number; earliest: number; taken: Set<number>;
}): number[] {
  const found = new Set<number>();
  for (let d = 0; d < o.days; d++) {
    const day = new Date(Date.parse(`${o.from}T00:00:00Z`) + d * 24 * 60 * MIN);
    const date = day.toISOString().slice(0, 10);
    if (o.daysOff?.includes(date)) continue;
    for (const w of o.windows.filter((x) => x.day === day.getUTCDay())) {
      for (let m = toMinutes(w.start); m + o.minutes <= toMinutes(w.end); m += o.minutes) {
        const at = toUtc(o.timeZone, date, m);
        if (at !== null && at >= o.earliest && !ticks(at, o.minutes).some((t) => o.taken.has(t))) found.add(at);
      }
    }
  }
  return [...found].sort((a, b) => a - b);
}
