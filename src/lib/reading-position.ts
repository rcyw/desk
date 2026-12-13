import { sitePath } from './site-path';

interface Position {
  path: string;
  article: string;
  top: number;
  query: string;
  beforeSearch?: number;
  keyboard: boolean;
}

const key = 'desk:reading-position';

// A window can be raised while the URL still belongs to another app.
type Visit = Position & { source: string };

function remember(position: Visit) {
  try {
    sessionStorage.setItem(key, JSON.stringify(position));
  } catch {
    // History still works when storage is disabled.
  }
}

function pending(): Visit | undefined {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? undefined;
  } catch {
    return undefined;
  }
}

// The desktop and reader are separate documents. The history entry handles
// browser Back, while the tab-local copy travels through the reader's link.
export function leaveList(position: Position) {
  remember({ ...position, source: location.pathname });
  if (position.path === location.pathname) {
    history.replaceState({ ...history.state, deskList: position }, '');
  }
}

export function resumeList(path: string): Position | undefined {
  if (path !== location.pathname) return;
  const previous = history.state?.deskList ?? pending();
  if (
    previous?.path !== path ||
    typeof previous.query !== 'string' ||
    !Number.isFinite(previous.top) ||
    (!history.state?.deskList &&
      document.referrer !== location.origin + previous.article)
  )
    return;
  return previous;
}

export function setReturnLink(link: HTMLAnchorElement) {
  const base = link.pathname;
  const from = document.referrer && new URL(document.referrer);
  if (!from || from.origin !== location.origin) return;

  // Restore paginated and topic links even with tab storage disabled.
  const isList = (path: string) =>
    path === base ||
    (base === sitePath('/blog/') && path === sitePath('/')) ||
    ['page/', 'topics/', 'archive/'].some((part) =>
      path.startsWith(base + part),
    );
  const previous = pending();
  if (
    previous?.article === location.pathname &&
    previous.source === from.pathname &&
    typeof previous.path === 'string' &&
    isList(previous.path)
  ) {
    link.pathname = previous.path;
    link.addEventListener('click', () => remember(previous));
  } else if (isList(from.pathname)) {
    link.pathname = from.pathname;
  }
}
