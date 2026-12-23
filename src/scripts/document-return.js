// Resolve only known Desk lists. A raised window can differ from the URL.
(() => {
  const from = document.referrer && new URL(document.referrer);
  if (!from || from.origin !== location.origin) return;
  const { key, home, apps, filters } = document.currentScript.dataset;
  const lists = JSON.parse(apps);
  const workspaceFilters = JSON.parse(filters);
  function resolve(path) {
    if (typeof path !== 'string' || !path.startsWith('/')) return;
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin) return;
    if (url.pathname === home) return { path: home, label: 'Latest' };
    for (const [app, entry, label] of lists) {
      if (!url.pathname.startsWith(entry)) continue;
      const suffix = url.pathname.slice(entry.length);
      if (!suffix) return { path: entry, label };
      if (app === 'akernel') {
        const view = suffix.slice(0, -1);
        if (
          view === 'overview' ||
          !suffix.endsWith('/') ||
          !Object.hasOwn(workspaceFilters, view)
        )
          return;
        const query = new URLSearchParams();
        for (const [name, value] of url.searchParams) {
          if (
            workspaceFilters[view].includes(name) &&
            !query.has(name) &&
            /^[a-z0-9-]+$/.test(value)
          )
            query.set(name, value);
        }
        const hash =
          view === 'timeline' && /^#event-[a-z0-9-]+$/.test(url.hash)
            ? url.hash
            : '';
        return {
          path: url.pathname + (query.size ? '?' + query : '') + hash,
          label,
        };
      }
      if (
        (['blog', 'research', 'github'].includes(app) &&
          /^page\/\d+\/$/.test(suffix)) ||
        (['blog', 'github'].includes(app) &&
          /^topics\/(?:[a-z0-9-]+\/(?:page\/\d+\/)?)?$/.test(suffix)) ||
        (app === 'brief' && /^archive\/(?:\d{4}-\d{2}\/)?$/.test(suffix))
      )
        return { path: url.pathname, label };
    }
  }
  let destination = resolve(from.pathname + from.search);
  let saved;
  try {
    const visit = JSON.parse(sessionStorage.getItem(key));
    if (
      visit?.article === location.pathname &&
      visit.source === from.pathname
    ) {
      const list = resolve(visit.path);
      if (list) {
        destination = list;
        // The list restores its state by the exact URL the reader returns to.
        saved = JSON.stringify({ ...visit, path: list.path });
      }
    }
  } catch {
    // Fall back to a same-origin list referrer without tab storage.
  }
  if (!destination) return;
  const selector = 'a[data-back-to-list]';
  document.addEventListener(
    'readystatechange',
    () => {
      for (const link of document.querySelectorAll(selector)) {
        link.href = destination.path;
        link.querySelector('[data-list-label]').textContent = destination.label;
      }
    },
    { once: true },
  );
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.(selector);
    if (!link) return;
    link.href = destination.path;
    if (!saved) return;
    try {
      sessionStorage.setItem(key, saved);
    } catch {
      // The resolved link still works without storage.
    }
  });
})();
