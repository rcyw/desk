function followOutline(outline: HTMLDetailsElement) {
  const narrow = matchMedia('(max-width: 730px)');
  const summary = outline.querySelector('summary')!;
  const label = outline.querySelector<HTMLElement>('.outline-current')!;
  const nav = outline.querySelector('nav')!;
  const sections = [...nav.querySelectorAll('a')].flatMap((link) => {
    const heading = document.getElementById(
      decodeURIComponent(link.hash.slice(1)),
    );
    return heading ? [{ link, heading }] : [];
  });
  let current: HTMLAnchorElement | undefined;
  let frame = 0;
  let width = window.innerWidth;
  let section = -1;
  let progress = 0;
  let pendingSection = -1;

  const topOf = (index: number) =>
    sections[index]?.heading.getBoundingClientRect().top ??
    document.documentElement.scrollHeight - window.scrollY;

  // Only scroll the outline itself. scrollIntoView can also move the article.
  function reveal() {
    if (!outline.open || !current) return;
    const item = current.getBoundingClientRect();
    const panel = nav.getBoundingClientRect();
    if (item.top < panel.top || item.bottom > panel.bottom)
      nav.scrollTop += item.top - panel.top - (panel.height - item.height) / 2;
  }

  function update() {
    frame = 0;
    const root = document.documentElement;
    const inset = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
    if (pendingSection >= 0) {
      // Once the menu has closed, honor the tap even if the hash didn't scroll.
      window.scrollBy(0, topOf(pendingSection) - inset);
      pendingSection = -1;
    } else if (width !== window.innerWidth && section >= 0) {
      // Keep the same passage in view as wrapping changes on rotation.
      const top = topOf(section);
      window.scrollBy(0, top + progress * (topOf(section + 1) - top) - inset);
    }
    width = window.innerWidth;
    // Use the actual anchor landing line. A parent heading and its first
    // subheading can both fit in the top few lines of the viewport.
    let lo = 0;
    let hi = sections.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (topOf(mid) <= inset + 10) lo = mid + 1;
      else hi = mid;
    }
    section = lo - 1;
    if (
      window.scrollY > 0 &&
      window.scrollY + window.innerHeight >= root.scrollHeight - 1
    ) {
      const target = sections.findIndex(
        ({ heading }) =>
          heading.matches(':target') &&
          heading.getBoundingClientRect().top >= inset - 1,
      );
      section = target >= 0 ? target : sections.length - 1;
    }
    if (section >= 0) {
      const top = topOf(section);
      progress = Math.max(
        0,
        (inset - top) / Math.max(1, topOf(section + 1) - top),
      );
    }
    const link = sections[section]?.link;
    if (link === current) return;
    current?.removeAttribute('aria-current');
    current = link;
    current?.setAttribute('aria-current', 'location');
    label.textContent = current?.textContent ?? '';
    if (!nav.matches(':focus-within, :hover')) reveal();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  function setOpen(open: boolean) {
    outline.open = open;
    schedule();
  }

  // A reader can open the native details while the script is downloading.
  setOpen(!narrow.matches || (outline.open && !location.hash));
  narrow.addEventListener('change', () => setOpen(!narrow.matches));
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('hashchange', schedule);
  window.addEventListener('resize', schedule);
  new ResizeObserver(schedule).observe(document.querySelector('article')!);
  outline.addEventListener('toggle', () => {
    if (!outline.open) return;
    if (
      narrow.matches &&
      nav.getBoundingClientRect().bottom > window.innerHeight
    )
      summary.scrollIntoView({ block: 'start' });
    reveal();
  });
  nav.addEventListener('click', (event) => {
    if (
      !narrow.matches ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    )
      return;
    const link = event.target.closest('a');
    if (!link) return;
    const index = sections.findIndex((section) => section.link === link);
    if (index < 0) return;

    event.preventDefault();
    pendingSection = index;
    if (location.hash !== link.hash) location.hash = link.hash;
    setOpen(false);
  });
  outline.addEventListener('focusout', (event) => {
    if (
      narrow.matches &&
      event.relatedTarget instanceof Node &&
      !outline.contains(event.relatedTarget)
    )
      outline.open = false;
  });
  document.addEventListener('pointerdown', (event) => {
    if (
      narrow.matches &&
      event.target instanceof Node &&
      !outline.contains(event.target)
    )
      outline.open = false;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && narrow.matches && outline.open) {
      outline.open = false;
      summary.focus({ preventScroll: true });
    }
  });
}

const outline = document.querySelector<HTMLDetailsElement>('.document-outline');
if (outline) followOutline(outline);
