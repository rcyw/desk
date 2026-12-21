// Run before the toolbar is parsed. Article modules may still be downloading
// when the reader follows the first link.
(() => {
  const from = document.referrer && new URL(document.referrer);
  if (!from || from.origin !== location.origin) return;

  const { key, list, home, latest } = document.currentScript.dataset;
  const isLatest = (path) => path === latest || path === home;
  const isList = (path) =>
    typeof path === 'string' &&
    (isLatest(path) ||
      path === list ||
      ['page/', 'topics/', 'archive/'].some((part) =>
        path.startsWith(list + part),
      ));

  let destination = from.pathname;
  let saved;
  try {
    const raw = sessionStorage.getItem(key);
    const visit = JSON.parse(raw);
    // A raised window may belong to a different list than the desktop URL.
    if (
      visit?.article === location.pathname &&
      visit.source === from.pathname &&
      isList(visit.path)
    ) {
      destination = visit.path;
      saved = raw;
    }
  } catch {
    // A same-app referrer still works without tab storage.
  }
  if (!isList(destination)) return;

  const selector = 'a[data-back-to-list]';
  document.addEventListener(
    'readystatechange',
    () => {
      for (const link of document.querySelectorAll(selector)) {
        link.pathname = destination;
        if (isLatest(destination))
          link.querySelector('[data-list-label]').textContent = 'Latest';
      }
    },
    { once: true },
  );

  document.addEventListener('click', (event) => {
    const link = event.target.closest?.(selector);
    if (!link) return;
    // The rest of the article HTML may not have arrived yet.
    link.pathname = destination;
    if (!saved) return;
    try {
      sessionStorage.setItem(key, saved);
    } catch {
      // Follow the resolved link even if storage became unavailable.
    }
  });
})();
