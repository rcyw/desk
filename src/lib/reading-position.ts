import type { PromptCategory } from './content-paths';
import type { RangeDays } from './latest';

export interface PromptView {
  filter: PromptCategory | 'all';
  collapsed: PromptCategory[];
}

interface Position {
  allDesk?: boolean;
  expanded?: string[];
  readingKey?: string;
  days?: RangeDays;
  prompts?: PromptView;
  path: string;
  article: string;
  hash?: string;
  top: number;
  query: string;
  beforeSearch?: number;
  keyboard: boolean;
}

export const readingPositionKey = 'desk:reading-position';

// A window can be raised while the URL still belongs to another app.
type Visit = Position & { source: string };

function remember(position: Visit) {
  try {
    sessionStorage.setItem(readingPositionKey, JSON.stringify(position));
  } catch {
    // History still works when storage is disabled.
  }
}

function pending(): Visit | undefined {
  try {
    return (
      JSON.parse(sessionStorage.getItem(readingPositionKey) ?? 'null') ??
      undefined
    );
  } catch {
    return undefined;
  }
}

// The desktop and reader are separate documents. The history entry handles
// browser Back, while the tab-local copy travels through the reader's link.
export function leaveList(position: Position) {
  remember({ ...position, source: location.pathname });
  if (position.path.split(/[?#]/)[0] === location.pathname) {
    history.replaceState({ ...history.state, deskList: position }, '');
  }
}

export function resumeList(path: string): Position | undefined {
  if (path.split(/[?#]/)[0] !== location.pathname) return;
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
