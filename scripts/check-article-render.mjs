/* global document, location, DOMParser */
import { preview } from 'astro';
import { chromium } from 'playwright';
import config from '../astro.config.mjs';

function checkLinks(page, selector) {
  return page.evaluate(
    async ({ site, base, selector }) => {
      const errors = [];
      const local = (href) => {
        const url = new URL(href, location.href);
        if (
          url.origin === new URL(site).origin &&
          url.pathname.startsWith(base + '/')
        )
          return new URL(url.pathname + url.search + url.hash, location.origin);
        if (url.origin === location.origin) return url;
      };
      const targets = new Map([[location.pathname, document]]);
      for (const link of document.querySelectorAll(
        `:is(${selector}) a[href]`,
      )) {
        const href = link.getAttribute('href');
        try {
          const url = local(href);
          if (!url) continue;
          if (!href || !url.pathname.startsWith(base + '/'))
            throw new Error('outside deployment base or empty');
          if (!targets.has(url.pathname)) {
            const response = await fetch(url.pathname);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const html = response.headers
              .get('content-type')
              ?.includes('text/html');
            targets.set(
              url.pathname,
              html
                ? new DOMParser().parseFromString(
                    await response.text(),
                    'text/html',
                  )
                : null,
            );
          }
          const target = targets.get(url.pathname);
          if (
            target &&
            url.hash &&
            !target.getElementById(decodeURIComponent(url.hash.slice(1)))
          )
            throw new Error('missing anchor');
        } catch (error) {
          errors.push(`Broken link ${href}: ${error.message}`);
        }
      }
      for (const image of document.querySelectorAll(`:is(${selector}) img`)) {
        const src = image.currentSrc || image.src;
        try {
          const url = local(src);
          if (!url && !src.startsWith('data:')) continue;
          image.loading = 'eager';
          if (url && url.href !== src) image.src = url.href;
          await image.decode();
          if (!image.naturalWidth) throw new Error();
        } catch {
          errors.push('Unreadable image: ' + src);
        }
      }
      return errors;
    },
    { site: config.site, base: config.base, selector },
  );
}

export async function checkArticle(page, timeout = 20000) {
  const issues = await page.evaluate(() => {
    const errors = [];
    const prose = document.querySelector('.article-prose');
    if (!prose) return ['Missing article body'];
    if (
      document.querySelectorAll('h1').length !== 1 ||
      !document.querySelector('h1#article-title')?.textContent.trim()
    )
      errors.push('Expected one nonempty article title');
    let depth = 1;
    for (const h of prose.querySelectorAll('h2,h3,h4,h5,h6')) {
      const next = Number(h.tagName[1]);
      if (
        next > depth + 1 ||
        !h.textContent.trim() ||
        !h.id ||
        document.getElementById(h.id) !== h
      )
        errors.push(
          `Invalid heading or duplicate anchor: ${h.tagName} ${h.textContent}`,
        );
      depth = next;
    }

    if (prose.classList.contains('prompt-prose')) {
      // The library counts H2s. Each should own exactly one copyable primary
      // template. The copy script may already have wrapped it in a toolbar.
      const headings = new Map();
      let current;
      for (const child of prose.children) {
        if (child.tagName === 'H2') {
          current = child;
          headings.set(current, 0);
        } else if (child.matches('.prompt-block, pre[data-language="text"]')) {
          if (!current || !child.querySelector('code')?.textContent.trim())
            errors.push('Missing prompt heading or empty template');
          else headings.set(current, headings.get(current) + 1);
        }
      }
      if (
        !headings.size ||
        headings.size !== prose.querySelectorAll('h2').length
      )
        errors.push('Expected top-level prompt headings');
      for (const [heading, count] of headings)
        if (count !== 1)
          errors.push(
            `Expected one template for "${heading.textContent}", found ${count}`,
          );
    }
    return errors;
  });
  issues.push(
    ...(await checkLinks(
      page,
      '.article-prose, .document-outline, .article-sources',
    )),
  );

  const raw = page.locator('.article-prose pre[data-language="mermaid"]');
  await raw
    .first()
    .waitFor({ state: 'detached', timeout })
    .catch((error) => {
      if (error.name !== 'TimeoutError') throw error;
    });
  for (const source of await raw.allTextContents())
    issues.push('Unrendered Mermaid: ' + source.slice(0, 120));
  const diagrams = page.locator('.article-prose .mermaid-diagram');
  const invalid = await diagrams.evaluateAll(
    (figures) =>
      figures.filter((figure) => {
        const box = figure.querySelector('svg')?.getBoundingClientRect();
        return !box?.width || !box.height;
      }).length,
  );
  if (invalid) issues.push(`${invalid} empty Mermaid diagrams`);
  if (issues.length) throw new Error(issues.join('\n'));
  return diagrams.count();
}

export async function checkArticles(routes) {
  const server = await preview({
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  const origin = 'http://127.0.0.1:' + server.port;
  let browser;
  try {
    // CI can reuse the runner's Chrome. Local checks use Playwright's pinned Chromium.
    browser = await chromium.launch({
      executablePath: process.env.DESK_CHROME_PATH || undefined,
    });
    const page = await browser.newPage({ serviceWorkers: 'block' });
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
    for (const route of routes) {
      try {
        const response = await page.goto(
          origin + config.base + '/' + route + '/',
        );
        if (!response.ok()) throw new Error('HTTP ' + response.status());
        if (['akernel', 'akernel/work', 'akernel/timeline'].includes(route)) {
          await page.locator('#akernel-content h1').waitFor();
          const errors = await checkLinks(
            page,
            '#akernel-content, .blog-toolbar',
          );
          if (errors.length) throw new Error(errors.join('\n'));
          console.log('Checked ' + route + ' (workspace links)');
          continue;
        }
        const count = await checkArticle(page);
        const expected =
          (await response.text()).match(/<pre\b[^>]*data-language="mermaid"/g)
            ?.length ?? 0;
        if (count !== expected)
          throw new Error(`Expected ${expected} diagrams, found ${count}`);
        console.log(`Checked ${route} (${count} diagrams)`);
      } catch (error) {
        throw new Error(`Rendering ${route}: ${error.message}`, {
          cause: error,
        });
      }
    }
  } finally {
    await browser?.close();
    await server.stop();
  }
}
