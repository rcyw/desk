import { sitePath } from '../lib/site-path';
import { navigate } from 'astro:transitions/client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  canonicalDeskPath,
  deskAppIds,
  deskApps,
  deskSections,
  siteName,
} from '../lib/desk-apps';
import type { DeskApp } from '../lib/desk-apps';
import { Desktop } from '../platinum';
import { initialIconPosition } from '../platinum/model';
import type {
  AppDefinition,
  AppWindowProps,
  DesktopAPI,
  DesktopViewport,
} from '../platinum';
import { PaperBird } from './PaperBird';
import { DeskView, type DeskPage } from './DeskView';

type DeskPages = Partial<Record<DeskApp, DeskPage>>;

interface DeskPageState {
  workspaceUrl: string;
  pages: DeskPages;
  currentPage: DeskPage;
  activatePage: (page: DeskPage) => void;
}

const PagesContext = createContext<DeskPageState | null>(null);
const controlStripKey = 'desk:control-strip-expanded';
const controlStripApps = [
  'brief',
  'papers',
] as const satisfies readonly DeskApp[];

function windowBounds(
  viewport: DesktopViewport,
  heightHint: number,
  app: DeskApp,
) {
  const { width: baseWidth, large, xShift, cascade } = deskApps[app];
  function openingSize(
    base: number,
    available: number,
    percent: number,
    maximum: number,
  ) {
    return Math.max(
      base,
      Math.min(maximum, Math.round((available * percent) / 100)),
    );
  }
  const limitWidth =
    viewport.width < 1280
      ? baseWidth
      : openingSize(
          baseWidth,
          viewport.width,
          large.widthPercent,
          large.maxWidth,
        );
  const limitHeight = openingSize(
    heightHint,
    viewport.height,
    large.heightPercent,
    large.maxHeight,
  );
  // Icons fill columns from right to left. Leave a gap on both sides.
  const iconEdge = initialIconPosition(deskAppIds.length - 1, viewport).x;
  const horizontalRoom = viewport.width >= 1100 ? 176 : 132;
  const width = Math.min(
    limitWidth,
    viewport.width - horizontalRoom,
    Math.max(360, iconEdge - 8),
  );
  const menu = viewport.menuHeight ?? 20;
  const availableHeight = Math.max(
    1,
    viewport.height - menu - (viewport.stripHeight ?? 24) - 32 - cascade,
  );
  const height = Math.min(limitHeight, availableHeight);
  // On a tall desktop, keep a little more space below the window than above.
  const free = availableHeight - height;
  const offset = Math.max(
    8,
    viewport.width >= 1280
      ? Math.round(free * 0.42)
      : Math.min(84, Math.round(free / 2)),
  );
  return {
    x: Math.min(
      Math.round((viewport.width - width) / 2 - xShift),
      Math.max(4, iconEdge - width - 4),
    ),
    y: menu + offset + cascade,
    width,
    height,
  };
}

function PageWindow({
  window: { id, appId, shaded },
  desktop: { activeWindowId },
}: AppWindowProps) {
  const app = appId as DeskApp;
  const { pages, currentPage, activatePage, workspaceUrl } =
    useContext(PagesContext)!;
  const page = pages[app];
  return page ? (
    <DeskView
      key={canonicalDeskPath(page.path)}
      page={page}
      address={
        app === 'akernel' && workspaceUrl.split(/[?#]/)[0] === page.path
          ? workspaceUrl
          : page.path
      }
      shaded={shaded}
      active={activeWindowId === id}
      onLaunch={(id, path) => {
        // The route may already be loaded in a background or closed window.
        if (id === currentPage.app && path === currentPage.path)
          activatePage(currentPage);
      }}
    />
  ) : null;
}

export function Desk({ page }: { page: DeskPage }) {
  const [cachedPages, setCachedPages] = useState<DeskPages>({
    [page.app]: page,
  });
  // Persist the last shareable URL even when another app owns the address bar.
  const [workspaceUrl, setWorkspaceUrl] = useState('');
  useLayoutEffect(() => {
    function update() {
      if (location.pathname.startsWith(deskApps.akernel.entryPath))
        setWorkspaceUrl(location.pathname + location.search + location.hash);
    }
    update();
    document.addEventListener('astro:after-swap', update);
    window.addEventListener('hashchange', update);
    window.addEventListener('popstate', update);
    return () => {
      document.removeEventListener('astro:after-swap', update);
      window.removeEventListener('hashchange', update);
      window.removeEventListener('popstate', update);
    };
  }, []);
  const [stripExpanded, setStripExpanded] = useState(true);
  const [showPaperBird, setShowPaperBird] = useState(false);
  const pages = { ...cachedPages, [page.app]: page };
  const previousPage = useRef(page);
  const desktop = useRef<DesktopAPI | null>(null);
  const pendingFocus = useRef<string | null>(null);

  useEffect(() => {
    try {
      setStripExpanded(localStorage.getItem(controlStripKey) !== 'false');
    } catch {
      // Keep the default when browser storage is unavailable.
    }
  }, []);

  function updateControlStrip(expanded: boolean) {
    setStripExpanded(expanded);
    try {
      localStorage.setItem(controlStripKey, String(expanded));
    } catch {
      // Keep the in-memory preference usable without storage.
    }
  }

  function showAbout() {
    void desktop.current?.dialog({
      title: siteName,
      icon: (
        <img src={sitePath('/favicon.svg')} alt="" width={32} height={32} />
      ),
      message: (
        <>
          Personal writing and project notes.
          <br />
          <a href="https://github.com/rcyw" rel="me">
            @rcyw on GitHub
          </a>
        </>
      ),
      buttons: [{ label: 'OK', value: 'ok', default: true }],
    });
  }

  const activatePage = useCallback((target: DeskPage) => {
    pendingFocus.current = deskApps[target.app].mainId;
    desktop.current?.openApp(target.app);
  }, []);

  const launchApplication = useCallback(
    (app: DeskApp) => {
      if (page.app === app) activatePage(page);
      else
        void navigate(
          (app === 'akernel' && workspaceUrl) ||
            cachedPages[app]?.path ||
            deskApps[app].entryPath,
        );
    },
    [activatePage, cachedPages, page, workspaceUrl],
  );

  const openApplication = useCallback(
    (app: DeskApp) => {
      const { entryPath } = deskApps[app];
      if (page.app === app && page.path === entryPath) activatePage(page);
      else void navigate(entryPath);
    },
    [activatePage, page],
  );

  const onDesktopReady = useCallback((api: DesktopAPI) => {
    const previous = desktop.current;
    desktop.current = api;
    const hasWindows = api.windows.length > 0;
    if (previous && previous.windows.length > 0 !== hasWindows) {
      setShowPaperBird(!hasWindows);
    }

    const active = api.windows.find(
      (window) => window.id === api.activeWindowId,
    );
    const main =
      active && !active.shaded
        ? document.getElementById(deskApps[active.appId as DeskApp].mainId)
        : null;
    const skipLink = document.querySelector<HTMLAnchorElement>('.skip-link');
    if (skipLink) {
      skipLink.hidden = !main;
      if (main) skipLink.setAttribute('href', `#${main.id}`);
    }
    if (main && pendingFocus.current === main.id) {
      main.focus({ preventScroll: true });
      pendingFocus.current = null;
    }
  }, []);

  useEffect(() => {
    const previous = previousPage.current;
    if (previous.path === page.path && previous.html === page.html) return;
    previousPage.current = page;
    setCachedPages((current) => ({ ...current, [page.app]: page }));
    activatePage(page);
  }, [activatePage, page]);

  const apps = useMemo<AppDefinition[]>(() => {
    return deskAppIds.map((app) => ({
      id: app,
      title: deskApps[app].label,
      icon: deskApps[app].icon,
      onLaunch: () => launchApplication(app),
      minSize: { width: 360, height: 280 },
      defaultBounds: (viewport) =>
        windowBounds(
          viewport,
          cachedPages[app]?.height ?? deskApps[app].height,
          app,
        ),
      component: PageWindow,
      menu: () => [
        {
          id: 'go',
          label: 'Go',
          items: [
            ...deskSections[app].map(({ label, menuLabel, href }) => ({
              label: menuLabel ?? label,
              action: () => (href ? navigate(href) : openApplication(app)),
            })),
            ...deskAppIds
              .filter((id) => id !== app)
              .map((id) => ({
                label: deskApps[id].label,
                action: () => openApplication(id),
              })),
          ],
        },
      ],
    }));
  }, [cachedPages, launchApplication, openApplication]);

  return (
    <PagesContext.Provider
      value={{ pages, currentPage: page, activatePage, workspaceUrl }}
    >
      <Desktop
        apps={apps}
        icons={deskAppIds.map((app) => ({
          id: app,
          label: deskApps[app].label,
          icon: deskApps[app].icon,
          appId: app,
          onOpen: () => launchApplication(app),
        }))}
        systemMenuIcon={
          <img src={sitePath('/favicon.svg')} alt="" width={16} height={16} />
        }
        desktopDecoration={
          showPaperBird && (
            <PaperBird onFinish={() => setShowPaperBird(false)} />
          )
        }
        initialWindows={[{ appId: page.app }]}
        wallpaper="lavender"
        controlStrip={stripExpanded}
        controlStripApps={controlStripApps}
        onControlStripChange={updateControlStrip}
        onAbout={showAbout}
        onReady={onDesktopReady}
      />
    </PagesContext.Provider>
  );
}
