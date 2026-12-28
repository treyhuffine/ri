import { describe, expect, it } from 'vitest';
import { durationFromNow, parseTypedDate, parseTypedMoment } from './date-input';

// A Wednesday.
const now = new Date(2026, 10, 4, 12, 0);

describe('parseTypedDate', () => {
  it.each([
    ['today', '2026-11-04'],
    ['tomorrow', '2026-11-05'],
    ['yesterday', '2026-11-03'],
    ['fri', '2026-11-06'],
    ['Friday', '2026-11-06'],
    ['next friday', '2026-11-13'],
    ['mon', '2026-11-09'],
    ['in 3 days', '2026-11-07'],
    ['in 2 weeks', '2026-11-18'],
    ['next week', '2026-11-11'],
  ])('reads %s relative to today', (text, expected) => {
    expect(parseTypedDate(text, now)).toBe(expected);
  });

  it.each([
    ['nov 12', '2026-11-12'],
    ['December 25', '2026-12-25'],
    ['11/12', '2026-11-12'],
    ['nov 1', '2027-11-01'],
    ['11/1', '2027-11-01'],
    ['jan 3', '2027-01-03'],
  ])('takes the next %s when no year is given', (text, expected) => {
    expect(parseTypedDate(text, now)).toBe(expected);
  });

  it.each([
    ['nov 1 2026', '2026-11-01'],
    ['11/12/2027', '2027-11-12'],
    ['2027-01-15', '2027-01-15'],
    ['Nov 12, 2026', '2026-11-12'],
  ])('keeps the year in %s, even a past date', (text, expected) => {
    expect(parseTypedDate(text, now)).toBe(expected);
  });

  it('stays on the local day late at night', () => {
    expect(parseTypedDate('tomorrow', new Date(2026, 10, 4, 23, 30))).toBe('2026-11-05');
  });

  it('drops a time', () => {
    expect(parseTypedDate('friday at 3pm', now)).toBe('2026-11-06');
  });

  it.each(['', '   ', 'banana', '12'])('returns null for %j', (text) => {
    expect(parseTypedDate(text, now)).toBeNull();
  });
});

describe('durationFromNow', () => {
  it('adds the chosen unit as elapsed time', () => {
    expect(durationFromNow(45, 'minutes', now)).toEqual(new Date(2026, 10, 4, 12, 45));
    expect(durationFromNow(15, 'hours', now)).toEqual(new Date(2026, 10, 5, 3));
    expect(durationFromNow(2, 'days', now)).toEqual(new Date(2026, 10, 6, 12));
  });

  it.each([0, -1, NaN, Infinity, 1e15])('rejects %s instead of saving an invalid date', (amount) => {
    expect(durationFromNow(amount, 'days', now)).toBeNull();
  });
});

describe('parseTypedMoment', () => {
  // Tuesday, Dec 15 2026, 4:30 PM local.
  const at = new Date(2026, 11, 15, 16, 30);

  it.each([
    ['5pm', new Date(2026, 11, 15, 17, 0)],
    ['3pm', new Date(2026, 11, 16, 15, 0)],
    ['2h', new Date(2026, 11, 15, 18, 30)],
    ['90m', new Date(2026, 11, 15, 18, 0)],
    ['in 30 min', new Date(2026, 11, 15, 17, 0)],
    ['2 hours', new Date(2026, 11, 15, 18, 30)],
    ['in an hour', new Date(2026, 11, 15, 17, 30)],
    ['tonight', new Date(2026, 11, 15, 22, 0)],
    ['tomorrow', new Date(2026, 11, 16)],
    ['tomorrow 9am', new Date(2026, 11, 16, 9, 0)],
    ['fri', new Date(2026, 11, 18)],
    ['dec 20', new Date(2026, 11, 20)],
  ])('reads %s', (text, expected) => {
    expect(parseTypedMoment(text, at)).toEqual(expected);
  });

  it.each(['', '   ', 'soon-ish', '0h', '9999999999999d', 'today', 'yesterday'])('refuses %j, which is not a time ahead', (text) => {
    expect(parseTypedMoment(text, at)).toBeNull();
  });
});
