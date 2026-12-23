import { sitePath } from './site-path';
import { workspaceViews, type View } from './akernel-model';
import { topicIndexes } from './topics';
import type { IconName } from '../platinum/types';

export const siteName = 'Wayne’s Desk';
export const papersName = 'Papers';
export const promptsName = 'Prompts';
export const researchName = 'Research';
export const deskAppIds = [
  'latest',
  'blog',
  'brief',
  'papers',
  'prompts',
  'github',
  'research',
  'akernel',
] as const;
export type DeskApp = (typeof deskAppIds)[number];

interface DeskAppConfig {
  label: string;
  entryPath: string;
  mainId: string;
  icon: IconName;
  width: number;
  height: number;
  large: {
    widthPercent: number;
    heightPercent: number;
    maxWidth: number;
    maxHeight: number;
  };
  xShift: number;
  cascade: number;
}

export const deskApps = {
  latest: {
    label: 'Latest',
    entryPath: sitePath('/latest/'),
    mainId: 'latest-content',
    icon: 'latest',
    width: 912,
    height: 448,
    large: {
      widthPercent: 73,
      heightPercent: 70,
      maxWidth: 1200,
      maxHeight: 680,
    },
    xShift: 6,
    cascade: 22,
  },
  blog: {
    label: 'Blog',
    entryPath: sitePath('/blog/'),
    mainId: 'main-content',
    icon: 'notes',
    width: 1064,
    height: 340,
    large: {
      widthPercent: 77,
      heightPercent: 70,
      maxWidth: 1240,
      maxHeight: 560,
    },
    xShift: 18,
    cascade: 0,
  },
  brief: {
    label: 'AI Brief',
    entryPath: sitePath('/brief/'),
    mainId: 'brief-content',
    icon: 'newspaper',
    width: 912,
    height: 380,
    large: {
      widthPercent: 69,
      heightPercent: 65,
      maxWidth: 1080,
      maxHeight: 520,
    },
    xShift: 6,
    cascade: 22,
  },
  papers: {
    label: papersName,
    entryPath: sitePath('/papers/'),
    mainId: 'papers-content',
    icon: 'papers',
    width: 912,
    height: 460,
    large: {
      widthPercent: 69,
      heightPercent: 65,
      maxWidth: 1080,
      maxHeight: 520,
    },
    xShift: -6,
    cascade: 44,
  },
  prompts: {
    label: promptsName,
    entryPath: sitePath('/prompts/'),
    mainId: 'prompts-content',
    icon: 'prompts',
    width: 880,
    height: 300,
    large: {
      widthPercent: 73,
      heightPercent: 79,
      maxWidth: 1160,
      maxHeight: 748,
    },
    xShift: 6,
    cascade: 66,
  },
  github: {
    label: 'GitHub',
    entryPath: sitePath('/github/'),
    mainId: 'github-content',
    icon: 'github',
    width: 960,
    height: 560,
    large: {
      widthPercent: 76,
      heightPercent: 75,
      maxWidth: 1200,
      maxHeight: 800,
    },
    xShift: -18,
    cascade: 88,
  },
  research: {
    label: researchName,
    entryPath: sitePath('/research/'),
    mainId: 'research-content',
    icon: 'research',
    width: 912,
    height: 380,
    large: {
      widthPercent: 73,
      heightPercent: 76,
      maxWidth: 1160,
      maxHeight: 624,
    },
    xShift: -6,
    cascade: 44,
  },
  akernel: {
    label: 'AKernel',
    entryPath: sitePath('/akernel/'),
    mainId: 'akernel-content',
    icon: 'akernel',
    width: 960,
    height: 560,
    large: {
      widthPercent: 76,
      heightPercent: 75,
      maxWidth: 1200,
      maxHeight: 800,
    },
    xShift: -6,
    cascade: 22,
  },
} as const satisfies Record<DeskApp, DeskAppConfig>;

// The launcher and Latest share one view. Keep the actual URL for article returns.
export function canonicalDeskPath(path: string) {
  return path === sitePath('/') ? deskApps.latest.entryPath : path;
}

interface DeskSection {
  label: string;
  menuLabel?: string;
  // Omit href for the app's main list, including its paginated views.
  href?: string;
}

export function workspacePath(view: View) {
  return deskApps.akernel.entryPath + (view === 'overview' ? '' : view + '/');
}

export const akernelSections = workspaceViews.map((view) => ({
  view,
  label: view[0].toUpperCase() + view.slice(1),
  href: view === 'overview' ? undefined : workspacePath(view),
}));

export const deskSections: Record<DeskApp, DeskSection[]> = {
  akernel: akernelSections,
  latest: [],
  blog: [{ label: 'Posts' }, { label: 'Topics', href: topicIndexes.blog }],
  brief: [
    { label: 'Current', menuLabel: 'Latest Issue' },
    { label: 'Archive', href: sitePath('/brief/archive/') },
  ],
  papers: [{ label: 'Library' }],
  prompts: [{ label: 'Library' }],
  github: [
    { label: 'Projects' },
    { label: 'Topics', href: topicIndexes.github },
  ],
  research: [{ label: 'Notes' }],
};
