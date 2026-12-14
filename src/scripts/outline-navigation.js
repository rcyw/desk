// The menu is usable before the article body or its modules arrive.
(() => {
  const outline = document.currentScript.closest('details');
  const narrow = matchMedia('(max-width: 730px)');
  outline.addEventListener('click', (event) => {
    if (
      !narrow.matches ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const link = event.target.closest?.('a[href^="#"]');
    if (!link) return;

    event.preventDefault();
    outline.open = false;
    const id = decodeURIComponent(link.hash.slice(1));
    const jump = () =>
      document.getElementById(id)?.scrollIntoView({ block: 'start' });
    if (document.readyState === 'loading' && !document.getElementById(id)) {
      // Another selection can supersede this one while the HTML is arriving.
      document.addEventListener(
        'readystatechange',
        () => {
          if (location.hash === link.hash) jump();
        },
        { once: true },
      );
    } else {
      // Scroll even when the fragment is unchanged or navigation is ignored.
      requestAnimationFrame(jump);
    }
    if (location.hash !== link.hash) location.hash = link.hash;
  });
})();
