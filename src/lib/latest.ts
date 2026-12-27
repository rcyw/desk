import type { DeskApp } from './desk-apps';

export const ranges = [2, 7, 30] as const;
export type RangeDays = (typeof ranges)[number];

export interface LatestEntry {
  app: Exclude<DeskApp, 'latest'>;
  href: string;
  title: string;
  tags?: string[];
  lang: string;
  date: string;
  updated: boolean;
}

export interface LatestListing {
  kind: 'item';
  today: string;
  entries: LatestEntry[];
}

// Publication dates follow Beijing time, regardless of the reader's time zone.
const dayMs = 86_400_000;
const offsetMs = 8 * 60 * 60 * 1000;

export function siteDay(now = Date.now()) {
  const local = now + offsetMs;
  return {
    today: new Date(local).toISOString().slice(0, 10),
    untilMidnight: dayMs - (local % dayMs),
  };
}

export function daysAgo(today: string, days: number) {
  return new Date(Date.parse(today) - days * dayMs).toISOString().slice(0, 10);
}

export function latestView(
  entries: LatestEntry[],
  today: string,
  selectedDays: RangeDays | undefined,
  needle: string,
) {
  const newest = entries.find((entry) => entry.date <= today)?.date;
  const days =
    selectedDays ??
    ranges.find((range) => newest && newest >= daysAgo(today, range - 1)) ??
    ranges[ranges.length - 1];
  const start = daysAgo(today, days - 1);
  const groups = new Map<string, LatestEntry[]>();
  let total = 0;
  let count = 0;
  let updated = 0;
  // Entries arrive newest first, so older articles cannot match this range.
  for (const entry of entries) {
    if (entry.date < start) break;
    if (entry.date > today) continue;
    total++;
    if (
      needle &&
      !entry.title.toLowerCase().includes(needle) &&
      !entry.tags?.some((tag) => tag.toLowerCase().includes(needle))
    )
      continue;
    count++;
    if (entry.updated) updated++;
    const group = groups.get(entry.date);
    if (group) group.push(entry);
    else groups.set(entry.date, [entry]);
  }
  return { today, days, groups, total, count, updated };
}
