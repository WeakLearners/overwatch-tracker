import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seasonLabelFor, seasonProblem, shortStamp } from './seasonNotice';

const seasons = [{ label: '2026 S4', start: '2026-08-11', end: '2026-10-06' }, { label: '2026 S5', start: '2026-10-06', end: null }];

test('the label year follows the start date, so a January start gets the new year', () => {
  assert.equal(seasonLabelFor('2026-12-09', 6), '2026 S6');
  assert.equal(seasonLabelFor('2027-01-06', 1), '2027 S1');
});
test('Confirm is allowed for a valid label and a later start', () => {
  assert.equal(seasonProblem('2026 S6', '2026-12-09', seasons), null);
});
test('each problem names its reason, with the same rules as the server', () => {
  assert.match(seasonProblem('', '2026-12-09', seasons) ?? '', /label/);
  assert.match(seasonProblem('2026 Season 6', '2026-12-09', seasons) ?? '', /look like/);
  assert.match(seasonProblem('2026 S6', '12/09', seasons) ?? '', /start date/);
  assert.match(seasonProblem('2026 S5', '2026-12-09', seasons) ?? '', /already exists/);
  assert.equal(seasonProblem('2026 S6', '2026-10-06', seasons), 'Start must be after 2026 S5 starts (2026-10-06).');
});
test('shortStamp gives date and time', () => {
  assert.match(shortStamp('2026-12-09T15:30:00'), /^2026-12-09 15:30$/);
});
