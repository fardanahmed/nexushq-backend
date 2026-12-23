import { describe, it, expect } from 'vitest';
import { localDate, openSlots, ticks, toUtc } from '../src/lib/slots.js';

const iso = (t: number | null) => t === null ? null : new Date(t).toISOString();

describe('time zones', () => {
  it('turns wall-clock time into UTC, summer and winter', () => {
    expect(iso(toUtc('Asia/Karachi', '2027-01-04', 9 * 60))).toBe('2027-01-04T04:00:00.000Z');
    expect(iso(toUtc('Asia/Kathmandu', '2027-01-04', 9 * 60))).toBe('2027-01-04T03:15:00.000Z');
    expect(iso(toUtc('Europe/London', '2027-01-04', 9 * 60))).toBe('2027-01-04T09:00:00.000Z');
    expect(iso(toUtc('Europe/London', '2027-07-05', 9 * 60))).toBe('2027-07-05T08:00:00.000Z');
  });

  it('gets the hours after a clock change right and skips the lost hour', () => {
    // London goes from 01:00 to 02:00 on 28 March 2027.
    expect(toUtc('Europe/London', '2027-03-28', 90)).toBeNull();
    expect(iso(toUtc('Europe/London', '2027-03-28', 120))).toBe('2027-03-28T01:00:00.000Z');
    expect(iso(toUtc('America/New_York', '2027-11-07', 9 * 60))).toBe('2027-11-07T14:00:00.000Z');
  });

  it('knows the date where the coach is', () => {
    expect(localDate('Asia/Karachi', Date.parse('2027-01-03T20:00:00Z'))).toBe('2027-01-04');
  });
});

describe('openSlots', () => {
  const base = {
    windows: [{ day: 1, start: '09:00', end: '11:00' }], timeZone: 'Asia/Karachi', minutes: 60, from: '2027-01-04', days: 7,
    earliest: 0, taken: new Set<number>()
  };

  it('offers only whole sessions inside the opening hours', () => {
    expect(openSlots(base).map(iso)).toEqual(['2027-01-04T04:00:00.000Z', '2027-01-04T05:00:00.000Z']);
    expect(openSlots({ ...base, minutes: 90 }).map(iso)).toEqual(['2027-01-04T04:00:00.000Z']);
  });

  it('leaves out times that are taken, even partly, and times that are too soon', () => {
    const quarter = ticks(Date.parse('2027-01-04T04:45:00Z'), 15);
    expect(openSlots({ ...base, taken: new Set(quarter) }).map(iso)).toEqual(['2027-01-04T05:00:00.000Z']);
    expect(openSlots({ ...base, earliest: Date.parse('2027-01-04T04:01:00Z') }).map(iso)).toEqual(['2027-01-04T05:00:00.000Z']);
  });
});
