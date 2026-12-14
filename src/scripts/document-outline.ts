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
  let landing: { scrollY: number; top: number } | undefined;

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
    if (width !== window.innerWidth && section >= 0) {
      // Keep the same passage in view as wrapping changes on rotation.
      const top = topOf(section);
      window.scrollBy(0, top + progress * (topOf(section + 1) - top) - inset);
    } else if (landing && current?.hash === location.hash) {
      // Late diagrams can move the heading or shift the scroll limit. A reader
      // scrolling away changes both the page offset and the heading position.
      const top = topOf(section);
      const stayed =
        window.scrollY === landing.scrollY || Math.abs(top - landing.top) < 1;
      if (stayed && Math.abs(top - inset) > 1) window.scrollBy(0, top - inset);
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
    const atBottom =
      window.scrollY > 0 &&
      window.scrollY + window.innerHeight >= root.scrollHeight - 1;
    if (atBottom) {
      const target = sections.findIndex(
        ({ heading }) =>
          heading.matches(':target') &&
          heading.getBoundingClientRect().top >= inset - 1,
      );
      section = target >= 0 ? target : sections.length - 1;
    }
    landing = undefined;
    if (section >= 0) {
      const top = topOf(section);
      // The last heading may have reached the scroll limit below the inset.
      if (narrow.matches && top >= inset - 1 && (atBottom || top <= inset + 1))
        landing = { scrollY: window.scrollY, top };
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
  setOpen(!narrow.matches || outline.open);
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
  outline.addEventListener('focusout', (event) => {
    // Safari can focus the enclosing <main> when a link is pressed.
    // Closing here would hide the link before it receives the click.
    const next = event.relatedTarget;
    if (
      narrow.matches &&
      next instanceof Node &&
      !outline.contains(next) &&
      !next.contains(outline)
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
