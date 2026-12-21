import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysAgo, latestView } from '../src/lib/latest.ts';

test('Latest opens the shortest range with updates, up to 30 calendar days', () => {
  const today = '2026-12-01';
  for (const [age, days] of [
    [0, 2],
    [1, 2],
    [2, 7],
    [6, 7],
    [7, 30],
    [29, 30],
    [30, 30],
  ]) {
    const entries = [{ date: '2026-12-02' }, { date: daysAgo(today, age) }];
    const view = latestView(entries, today, undefined, '');
    assert.equal(view.days, days);
    assert.equal(view.count, age < 30 ? 1 : 0);
  }
  assert.equal(latestView([], today, undefined, '').days, 30);
});

test('Latest respects manual ranges and does not expand for search results', () => {
  const entries = [
    { date: '2026-12-01', title: 'New' },
    { date: '2026-11-28', title: 'Older' },
  ];
  assert.equal(latestView(entries, '2026-12-01', undefined, 'older').count, 0);
  assert.equal(latestView(entries, '2026-12-01', 7, 'older').count, 1);
  assert.equal(latestView(entries, '2026-12-03', 2, '').count, 0);
});
