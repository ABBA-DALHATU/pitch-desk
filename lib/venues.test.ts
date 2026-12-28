// The searches behind the two tools: each filter narrows, a price written as text counts as its number, a day is
// checked against the calendar, and the sample schedule of a day never changes.

import assert from 'node:assert/strict';
import test from 'node:test';
import { isCalendarDate, numberFromText, openSlots, searchVenues, VENUES } from './venues.ts';

const idsOf = (venues: { id: string }[]) => venues.map((venue) => venue.id);

test('no filter lists every venue, and each filter narrows the list', () => {
  assert.equal(searchVenues({}).length, VENUES.length);
  assert.deepEqual(idsOf(searchVenues({ area: 'Wuse' })), ['wuse-indoor-court', 'wuse-padel-house']);
  assert.deepEqual(idsOf(searchVenues({ sport: 'five-a-side football', maxPricePerHour: 15_000 })),
    ['gwarinpa-community-turf', 'garki-school-pitch']);
  assert.deepEqual(searchVenues({ area: 'Maitama', sport: 'padel' }), []);
});

test('a price written as text counts as its number, with or without commas', () => {
  assert.equal(numberFromText('15000'), 15_000);
  assert.equal(numberFromText('15,000'), 15_000);
  assert.equal(numberFromText(null), undefined);
  assert.equal(numberFromText('cheap'), 'cheap');
  assert.equal(numberFromText(12_000), 12_000);
});

test('a date is a real day of the calendar written as YYYY-MM-DD', () => {
  assert.equal(isCalendarDate('2027-01-15'), true);
  assert.equal(isCalendarDate('2028-02-29'), true);
  assert.equal(isCalendarDate('2027-02-29'), false);
  assert.equal(isCalendarDate('2027-13-01'), false);
  assert.equal(isCalendarDate('15/01/2027'), false);
  assert.equal(isCalendarDate('tomorrow'), false);
});

test('the open hours of a day stay inside the venue\'s hours and are the same on every read', () => {
  const first = openSlots('garki-school-pitch', '2027-01-15');
  assert.ok(first);
  assert.deepEqual(openSlots('garki-school-pitch', '2027-01-15'), first);
  assert.ok(first.open.length > 0 && first.open.length < 9, 'some hours are open and some are taken');
  for (const hour of first.open) {
    assert.match(hour, /^(09|1[0-7]):00$/, `${hour} is between 09:00 and 17:00`);
  }
  assert.notDeepEqual(openSlots('garki-school-pitch', '2027-01-16')?.open, first.open);
  assert.equal(openSlots('no-such-venue', '2027-01-15'), null);
});
