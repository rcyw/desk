import { useLayoutEffect, useState } from 'react';
import { deskApps } from '../lib/desk-apps';
import {
  daysAgo,
  ranges,
  siteDay,
  latestView,
  type LatestListing,
  type RangeDays,
} from '../lib/latest';
import { PixelIcon } from '../platinum';
import { PreviewTitle } from './ListSearch';

export function useLatest(
  listing: LatestListing | undefined,
  days: RangeDays | undefined,
  needle: string,
) {
  const [today, setToday] = useState(listing?.today);
  useLayoutEffect(() => {
    if (!listing) return;
    // A cached page may have been built on a different day.
    let timer: number;
    const refresh = () => {
      clearTimeout(timer);
      const day = siteDay();
      setToday(day.today);
      timer = window.setTimeout(refresh, day.untilMidnight);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [listing]);
  if (!listing || !today) return;
  return latestView(listing.entries, today, days, needle);
}

type LatestView = ReturnType<typeof latestView>;
interface RangeProps {
  days: RangeDays;
  onDays: (days: RangeDays) => void;
}

export function LatestRanges({ days, onDays }: RangeProps) {
  return (
    <div className="latest-ranges" role="group" aria-label="Date range">
      {ranges.map((value) => (
        <button
          key={value}
          type="button"
          className="p9-button surface-button"
          aria-pressed={value === days}
          aria-label={value + ' Days'}
          onClick={() => onDays(value)}
        >
          {value}
          <span>Days</span>
        </button>
      ))}
    </div>
  );
}

export function LatestList({
  view,
  onDays,
  needle,
}: {
  view: LatestView;
  onDays: (days: RangeDays) => void;
  needle: string;
}) {
  const { today, groups, days } = view;
  const yesterday = daysAgo(today, 1);
  const next = ranges.find((value) => value > days);
  return (
    <>
      <h1 className="visually-hidden">Latest</h1>
      {!view.count && (
        <div className="blog-empty">
          <p>
            {needle ? 'No matches' : 'No new or updated items'} in the last{' '}
            {days} days.
          </p>
          {next && (
            <button
              type="button"
              className="p9-button surface-button"
              onClick={() => onDays(next)}
            >
              Show {next} Days
            </button>
          )}
        </div>
      )}
      {[...groups].map(([date, items]) => (
        <section className="latest-day" key={date}>
          <h2>
            <time dateTime={date}>{date}</time>
            {date === today ? 'Today' : date === yesterday ? 'Yesterday' : ''}
          </h2>
          <ul className="post-list" role="list">
            {items.map(({ app, title, lang, tags, href, updated }) => (
              <li key={href}>
                <a href={href} data-astro-reload="" className="latest-row">
                  <span className="latest-app">
                    <PixelIcon name={deskApps[app].icon} size={16} />
                    {deskApps[app].label}
                  </span>
                  <PreviewTitle
                    as="span"
                    title={title}
                    lang={lang}
                    tags={tags}
                    needle={needle}
                  />
                  <span className="latest-status" data-updated={updated}>
                    {updated ? 'Updated' : 'New'}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

export function LatestCount({ view }: { view: LatestView }) {
  const { count } = view;
  return (
    <output className="blog-result-count" aria-live="polite">
      {count} {count === 1 ? 'item' : 'items'}
      <span className="latest-breakdown">
        {' '}
        · {count - view.updated} new · {view.updated} updated
      </span>
    </output>
  );
}
