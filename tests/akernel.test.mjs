import assert from 'node:assert/strict';
import { test } from 'node:test';
import { akernelId } from '../src/lib/content-paths.ts';
import {
  compareDates,
  filterQuery,
  githubObject,
  matchesRecord,
  readFilters,
  shanghaiDate,
  validateReferences,
} from '../src/lib/akernel-model.ts';

test('AKernel paths and stable identifiers', () => {
  assert.equal(akernelId('overview.yaml'), 'overview');
  assert.equal(akernelId('notes/my-note.md'), 'notes/my-note');
  assert.equal(akernelId('notes/repositories.md'), 'notes/repositories');
  assert.equal(akernelId('events/repositories.md'), 'events/repositories');
  for (const invalid of [
    'notes/index.md',
    'events/not_OK.md',
    'projects/first.md',
    'notes/a/b.md',
    'overview.MD',
  ])
    assert.throws(() => akernelId(invalid), /Expected AKernel/);
});

test('Shanghai dates keep day-only precision and stable tie breaks in both directions', () => {
  assert.deepEqual(shanghaiDate('2026-12-31T16:01:02Z'), {
    date: '2027-01-01',
    time: '00:01:02',
  });
  assert.deepEqual(shanghaiDate('2026-12-31'), { date: '2026-12-31' });
  const rows = [
    '2026-12-31',
    '2027-01-01',
    '2026-12-31T16:00:00Z',
    '2027-01-01T00:00:00+08:00',
    '2026-12-31T17:00:00Z',
  ].map((eventAt, i) => ({ id: String(i), eventAt, ...shanghaiDate(eventAt) }));
  assert.deepEqual(
    rows.toSorted(compareDates).map((row) => row.id),
    ['4', '2', '3', '1', '0'],
  );
  assert.deepEqual(
    rows.toSorted((a, b) => compareDates(a, b, true)).map((row) => row.id),
    ['0', '2', '3', '4', '1'],
  );
});

const record = {
  id: 'blog/first',
  title: 'Test',
  keywords: 'PR #14',
  date: '2026-12-20',
  description: 'Short article',
  repositories: ['one', 'two'],
  components: ['runtime'],
  workType: 'architecture',
};
const workspace = {
  work: [record],
  repositories: [
    { id: 'one', url: 'https://github.com/test/one' },
    { id: 'two', url: 'https://github.com/test/two' },
  ],
  events: [],
};

test('shareable facets intersect, ignore only bad values and drop timeline options on Work', () => {
  const { filters, ignored } = readFilters(
    workspace,
    '?repo=two&work=architecture&component=runtime&order=asc&unknown=1',
    'timeline',
  );
  assert.ok(ignored);
  assert.equal(
    filterQuery(filters, 'work'),
    '?repo=two&component=runtime&work=architecture',
  );
  assert.equal(filterQuery(filters, 'overview'), '');
  assert.ok(matchesRecord(record, filters, '#14'));
  assert.ok(!matchesRecord(record, { ...filters, work: 'research' }, ''));
  assert.ok(!matchesRecord(record, filters, '#140'));
});

test('each workspace view accepts only the filters it can show', () => {
  const query = 'repo=one&repo=two&component=missing&order=asc&publications=1';
  for (const [view, expected] of [
    ['overview', {}],
    ['work', { repo: 'one' }],
    ['timeline', { repo: 'one', order: 'asc' }],
  ]) {
    const { filters, ignored } = readFilters(workspace, query, view);
    assert.equal(ignored, true);
    assert.deepEqual(filters, expected);
    const clean = readFilters(workspace, filterQuery(filters, view), view);
    assert.deepEqual(clean.filters, filters);
    assert.equal(clean.ignored, false);
  }
  const withEvents = { ...workspace, events: [record] };
  const { filters, ignored } = readFilters(
    withEvents,
    'publications=1',
    'timeline',
  );
  assert.equal(ignored, false);
  assert.deepEqual(filters, { publications: '1' });
});

test('resolve exact cross-links and reject duplicate GitHub events by object and action', () => {
  validateReferences(workspace);
  assert.throws(
    () =>
      validateReferences({
        ...workspace,
        work: [{ ...record, repositories: ['absent'] }],
      }),
    /Unknown repository/,
  );
  assert.throws(
    () =>
      validateReferences({
        ...workspace,
        work: [{ ...record, related: ['blog/missing'] }],
      }),
    /Invalid related/,
  );
  const event = {
    id: 'merged',
    action: 'pr-merged',
    sources: [{ url: 'https://github.com/Test/one/pull/14' }],
  };
  const second = {
    ...event,
    id: 'second',
    sources: [{ url: 'https://github.com/test/one/pull/14/files#diff' }],
  };
  assert.throws(
    () => validateReferences({ ...workspace, events: [event, second] }),
    /Duplicate event/,
  );
  validateReferences({
    ...workspace,
    events: [event, { ...second, action: 'validated' }],
  });
  assert.equal(
    githubObject('https://github.com/test/one/issues/abc'),
    undefined,
  );
  assert.equal(githubObject('https://example.com/test/one/pull/14'), undefined);
});
