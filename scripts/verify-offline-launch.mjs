/* global caches, document, getComputedStyle, innerWidth, requestAnimationFrame */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkArticle } from './check-article-render.mjs';
import { preview } from 'astro';
import { chromium, devices, webkit } from 'playwright';

for (const [name, browser, options] of [
  ['desktop Chromium', chromium, { viewport: { width: 1280, height: 800 } }],
  ['Android Chromium', chromium, devices['Pixel 7']],
  ['iPhone WebKit', webkit, devices['iPhone 13']],
]) {
  test(`first Desk visit supports a cold offline launch on ${name}`, async (t) => {
    const profile = await mkdtemp(join(tmpdir(), 'desk-offline-'));

    const server = await preview({
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
    });
    let serving = true;

    const root = `http://127.0.0.1:${server.port}/desk/`;
    let context;
    t.after(async () => {
      await context?.close();
      if (serving) await server.stop();
      await rm(profile, { recursive: true, force: true });
    });
    context = await browser.launchPersistentContext(profile, options);
    const first = await context.newPage();
    await first.goto(root);
    await first.getByRole('main', { name: 'Latest' }).waitFor();
    assert.equal(first.url(), root);
    // Pick a post outside the first page without warming the browser cache.
    const catalog = await fetch(root + 'search/blog.v1.json');
    const { posts } = await catalog.json();
    const title = posts.at(-1).title;
    await first.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
    );
    const start = await first.evaluate(async () => {
      const response = await fetch(
        document.querySelector('link[rel="manifest"]').href,
      );
      return new URL((await response.json()).start_url, response.url).href;
    });
    await context.close();
    await server.stop();
    serving = false;

    context = await browser.launchPersistentContext(profile, options);
    const reopened = await context.newPage();
    const errors = [];
    reopened.on('pageerror', (error) => errors.push(error.message));
    reopened.on('requestfailed', (request) => {
      if (request.url().startsWith(root + '_astro/'))
        errors.push(request.url());
    });
    const launch = await reopened.goto(start);
    assert.equal(launch.status(), 200);
    await reopened.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
    assert.ok(await reopened.getByRole('main', { name: 'Latest' }).isVisible());
    assert.equal(
      await reopened.locator('html').getAttribute('data-reading-theme'),
      'light',
    );
    await reopened
      .getByRole('button', { name: 'Dark', exact: true })
      .first()
      .click();
    assert.equal(
      await reopened.locator('html').getAttribute('data-reading-theme'),
      'dark',
    );
    assert.ok(
      await reopened.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.ok(
      await reopened.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].some((font) => font.status === 'loaded');
      }),
    );
    assert.equal(reopened.url(), root);
    await reopened.goto(root + 'blog/');
    assert.ok(
      !(await reopened.locator('.blog-post-title').allTextContents()).includes(
        title,
      ),
    );
    await reopened.getByRole('button', { name: 'Search posts' }).click();
    const search = reopened.getByRole('searchbox');
    await search.fill(title);
    await reopened.locator('.blog-post-title mark').first().waitFor();
    assert.equal(
      await reopened.locator('.blog-post-title').first().textContent(),
      title,
    );
    await search.press('Escape');
    assert.equal(await search.isVisible(), false);
    const latest = await reopened.goto(root + 'latest/');
    assert.equal(latest.status(), 200);
    await reopened
      .getByRole('button', { name: /Days$/, pressed: true })
      .waitFor();
    const missing = await reopened.goto(root + 'papers/');
    assert.equal(missing.status(), 503);
    assert.equal(await reopened.locator('h1').innerText(), 'Offline');
    assert.deepEqual(errors, []);
  });
}

test('visited sections can search offline without installing every catalog at launch', async (t) => {
  const server = await preview({
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const root = `http://127.0.0.1:${server.port}/desk/`;
  await page.goto(root);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const cases = [];
  for (const [app, path] of [
    ['research', 'research/'],
    ['github', 'github/page/2/'],
    ['brief', 'brief/archive/'],
    ['papers', 'papers/'],
    ['prompts', 'prompts/'],
  ]) {
    const url = root + 'search/' + app + '.v1.json';
    assert.equal(
      await page.evaluate(async (url) => !!(await caches.match(url)), url),
      false,
    );
    const { entries } = await (await fetch(url)).json();
    const entry = app === 'brief' ? entries.at(-1) : entries[0];
    const loaded = page.waitForResponse(url);
    await page.goto(root + path);
    assert.ok((await loaded).fromServiceWorker());
    assert.ok(
      await page.evaluate(async (url) => !!(await caches.match(url)), url),
    );
    cases.push({ path, entry });
  }
  await page.context().setOffline(true);
  for (const { path, entry } of cases) {
    const response = await page.goto(root + path);
    assert.equal(response.status(), 200);
    assert.equal(response.fromServiceWorker(), true);
    await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
    await page.locator('.blog-search button').click();
    await page.getByRole('searchbox').fill(entry.title);
    await page.locator('.post-preview-title mark').first().waitFor();
    assert.equal(
      await page.locator('.post-preview').first().getAttribute('href'),
      entry.href,
    );
    if (entry.sections?.length) {
      const section = entry.sections[0];
      await page.getByRole('searchbox').fill(section.title);
      await page
        .locator('.prompt-matches a')
        .filter({ hasText: section.title })
        .first()
        .waitFor();
    }
  }
});

test('the open GitHub window keeps its project columns when switching to Blog', async (t) => {
  const server = await preview({
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 848, height: 854 },
  });
  const root = `http://127.0.0.1:${server.port}/desk/`;
  await page.goto(root + 'github/');
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();

  const row = page.locator('#github-content .project-row').first();
  const columns = async () => {
    const content = await row.locator('.post-preview').boundingBox();
    const metadata = await row.locator('.project-meta').boundingBox();
    assert.ok(content && metadata);
    assert.ok(metadata.x > content.x + content.width);
    assert.equal(metadata.y, content.y);
  };
  await columns();

  const toolbar = page.getByRole('navigation', { name: 'GitHub navigation' });
  assert.equal(
    await toolbar.getByRole('link', { name: 'Blog', exact: true }).count(),
    0,
  );
  await page
    .locator('.p9-desktop-icon')
    .getByText('Blog', { exact: true })
    .dblclick();
  await page.waitForURL(root + 'blog/');
  await page.locator('#main-content .blog-post-row').first().waitFor();
  await columns();
});

async function previewPage(t, engine, options) {
  const server = await preview({
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  t.after(() => server.stop());
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block', ...options });
  const root = `http://127.0.0.1:${server.port}/desk/`;
  return { page, root };
}

async function openDesk(t, options, path = '') {
  const { page, root } = await previewPage(t, chromium, options);
  await page.goto(root + path);
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  return { page, root };
}

test('AI Brief shares destinations across Go and the toolbar and restores focus', async (t) => {
  const { page, root } = await openDesk(t, {}, 'brief/');
  const toolbar = page.getByRole('navigation', { name: 'AI Brief navigation' });
  const current = toolbar.getByRole('link', { name: 'Current' });
  const archive = toolbar.getByRole('link', { name: 'Archive' });
  // The URL can change before the persisted desktop renders the new toolbar.
  const activePage = page.locator('[aria-current="page"]');
  const go = page.getByRole('button', { name: 'Go', exact: true });

  await go.press('Enter');
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await page.waitForURL(root + 'brief/archive/');
  await archive.and(activePage).waitFor();
  assert.equal(await current.getAttribute('aria-current'), null);

  await go.press('Enter');
  await page.getByRole('menuitem', { name: 'Latest Issue' }).click();
  await page.waitForURL(root + 'brief/');
  await page.locator('#brief-content:focus').waitFor();
  await current.and(activePage).waitFor();
  assert.equal(await archive.getAttribute('aria-current'), null);
  assert.equal(
    await page.locator('.skip-link').getAttribute('href'),
    '#brief-content',
  );
});

test('mobile app navigation still opens Blog', async (t) => {
  const { page, root } = await openDesk(t, devices['Pixel 7'], 'github/');
  await page
    .getByRole('navigation', { name: 'GitHub navigation' })
    .getByRole('link', { name: 'Blog', exact: true })
    .tap();
  await page.waitForURL(root + 'blog/');
  await page.getByRole('main', { name: 'Blog', exact: true }).waitFor();
});

async function latestArticle(t) {
  const { page, root } = await previewPage(t, chromium, devices['Pixel 7']);
  // Anchor the clock to an actual article, even if the site hasn't published recently.
  await page.goto(root + 'blog/');
  const first = page.locator('.blog-post-title').first();
  const href = await first.getAttribute('href');
  const title = await first.textContent();
  await page.goto(new URL(href, root).href);
  const dates = await page.locator('.article-header time').allTextContents();
  const date = dates.at(-1);
  const midnight = Date.parse(date + 'T00:00:00+08:00');
  return { page, root, href, title, dates, midnight };
}

test('Latest recalculates automatic ranges after reading and keeps manual ranges across app switches', async (t) => {
  const { page, root, midnight } = await latestArticle(t);
  await page.clock.setFixedTime(new Date(midnight));
  await page.goto(root);
  const app = page.locator('[data-app-id="latest"]');
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  await app.getByRole('button', { name: '2 Days', pressed: true }).waitFor();
  await app.locator('.latest-row').first().tap();
  const back = page.locator('[data-back-to-list]').first().getByText('Latest');
  await back.waitFor();
  await page.clock.setFixedTime(new Date('2100-01-01T00:00:00Z'));
  await back.tap();
  await page.waitForURL(root);
  await app.getByRole('button', { name: '30 Days', pressed: true }).waitFor();
  await app.getByRole('button', { name: '7 Days', exact: true }).tap();
  await app.locator('[data-desk-app="blog"]').tap();
  await page.waitForURL(root + 'blog/');
  await page.locator('[data-app-id="blog"] [data-desk-app="latest"]').tap();
  await page.waitForURL(root + 'latest/');
  await app.getByRole('button', { name: '7 Days', pressed: true }).waitFor();
});

test('Latest filters by calendar day and restores the selected range after reading', async (t) => {
  const { page, root, href, title, dates, midnight } = await latestArticle(t);
  const day = 86_400_000;
  await page.clock.install({ time: new Date(midnight + day * 2 - 60000) });
  await page.goto(root);
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  await page.getByRole('main', { name: 'Latest' }).waitFor();
  const app = page.locator('[data-app-id="latest"]');
  await app.getByRole('button', { name: '2 Days', pressed: true }).waitFor();
  const article = app.locator(`.latest-row[href="${href}"]`);
  await article.waitFor();
  assert.equal(
    await article.locator('.latest-status').textContent(),
    dates.length > 1 ? 'Updated' : 'New',
  );
  // A manual choice stays fixed across midnight, even when the list empties.
  await app.getByRole('button', { name: '7 Days', exact: true }).tap();
  await app.getByRole('button', { name: '2 Days', exact: true }).tap();
  await page.clock.fastForward(61000);
  await article.waitFor({ state: 'detached' });
  await app.getByRole('button', { name: '7 Days', exact: true }).tap();
  await article.waitFor();
  await page.clock.fastForward(day * 5);
  await article.waitFor({ state: 'detached' });
  await app.getByRole('button', { name: '30 Days', exact: true }).tap();
  const paths = await app
    .locator('.latest-row')
    .evaluateAll((links) => links.map((link) => link.pathname));
  assert.equal(new Set(paths).size, paths.length);
  await app.locator('.blog-search button').tap();
  await app.getByRole('searchbox').fill(title);
  await article.tap();
  await page.locator('[data-back-to-list]').first().getByText('Latest').tap();
  await page.waitForURL(root);
  await app.getByRole('button', { name: '30 Days', pressed: true }).waitFor();
  assert.equal(await app.getByRole('searchbox').inputValue(), title);
  await article.waitFor();
  await page.clock.setFixedTime(new Date('2100-01-01T00:00:00Z'));
  await page.goto(root + 'latest/');
  await app.getByRole('button', { name: '30 Days', pressed: true }).waitFor();
  await app.getByRole('button', { name: '2 Days', exact: true }).tap();
  await page.getByRole('button', { name: 'Show 7 Days' }).tap();
  await page.getByRole('button', { name: '7 Days', pressed: true }).waitFor();
});

test('app searches cover other pages, issue dates, paper titles and note summaries', async (t) => {
  const { page, root } = await previewPage(t, chromium, devices['Pixel 7']);
  async function visit(path) {
    await page.goto(new URL(path, root).href);
    await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  }
  async function search(query, href, field = 'a[data-astro-reload]') {
    const main = page.locator('.blog-content');
    const original = await main.innerText();
    await page.locator('.blog-search button').tap();
    const input = page.getByRole('searchbox');
    await input.fill(query.toLowerCase());
    const result = main.locator('a[data-astro-reload]').first();
    await main.locator(field).first().locator('mark').first().waitFor();
    assert.equal(await result.getAttribute('href'), href);
    assert.equal(await page.locator('.blog-pagination').isVisible(), false);
    await input.fill('missing item 3bfd11');
    await page.getByText('0 matches').waitFor();
    await input.press('Escape');
    assert.equal(await main.innerText(), original);
  }

  await visit('github/');
  const first = page.locator('.post-preview').first();
  const project = await first.locator('h2').innerText();
  const link = await first.getAttribute('href');
  const topicLink = page.locator('.project-meta a').first();
  const topic = await topicLink.innerText();
  const topicPath = await topicLink.getAttribute('href');
  await visit('github/page/2/');
  await search(project, link);
  await search(topic, link, '.project-meta a');
  await visit(topicPath);
  await page.locator('.blog-search button').tap();
  await page.getByRole('searchbox').fill(project);
  await first.locator('mark').waitFor();
  assert.equal(await page.locator('.blog-heading h1').innerText(), topic);
  assert.equal(await first.getAttribute('href'), link);

  await visit('brief/archive/');
  const oldest = page.locator('.brief-months a').last();
  await visit(await oldest.getAttribute('href'));
  const date = await first.locator('time').innerText();
  const issue = await first.getAttribute('href');
  for (const path of ['brief/', 'brief/archive/']) {
    await visit(path);
    await search(date, issue);
  }
  await visit('papers/');
  await search(
    await first.locator('p').last().innerText(),
    await first.getAttribute('href'),
    '.post-preview p:last-child',
  );
  for (const path of ['papers/', 'research/']) {
    await visit(path);
    await search(
      await first.locator('p').first().innerText(),
      await first.getAttribute('href'),
    );
  }
});

test('desktop windows use available height and clear wrapped icon columns', async (t) => {
  const { page, root } = await previewPage(t, chromium, {});
  for (const height of [854, 480]) {
    await page.setViewportSize({ width: 805, height });
    for (const app of [
      'latest',
      'blog',
      'brief',
      'papers',
      'prompts',
      'github',
      'research',
      'akernel',
    ]) {
      await page.goto(root + app + '/');
      await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
      const bounds = await page.locator('.p9-window').boundingBox();
      const icon = await page.locator('.p9-desktop-icon').last().boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= icon.x, app);
      assert.ok(bounds.height >= height * 0.6, app);
      assert.ok(bounds.y >= 20 && bounds.y + bounds.height <= height - 24, app);
    }
  }
});

test('large desktop windows grow within the available space and keep the icon column clear', async (t) => {
  const { page, root } = await previewPage(t, chromium, {});
  for (const app of ['blog', 'latest', 'prompts']) {
    let previous;
    for (const [width, height] of [
      [1280, 800],
      [1456, 861],
      [1920, 1080],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto(root + app + '/');
      await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
      const bounds = await page.locator('.p9-window').boundingBox();
      const icon = await page.locator('.p9-desktop-icon').first().boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= icon.x);
      assert.ok(bounds.y >= 20 && bounds.y + bounds.height <= height - 24);
      if (previous) {
        assert.ok(bounds.width > previous.width);
        assert.ok(bounds.height >= previous.height);
      }
      previous = bounds;
    }
  }
});

test('Prompts keeps collapsed groups and the mobile category across reading and search', async (t) => {
  const { page, root } = await openDesk(t, devices['Pixel 7'], 'prompts/');
  const category = page.getByRole('combobox', { name: 'Category' });
  const group = page.getByRole('button', { name: /Engineering.*collection/ });
  const list = page.locator('#prompts-content');
  await list.evaluate((el) => {
    el.scrollTop = 96;
  });
  await group.tap();
  assert.equal(await group.getAttribute('aria-expanded'), 'false');
  assert.ok((await group.boundingBox()).y >= (await list.boundingBox()).y);
  await category.selectOption('creative');
  const rows = page.locator('.prompt-library .post-preview');
  const title = await rows.first().locator('.post-preview-title').innerText();
  await rows.first().tap();
  await page.locator('[data-back-to-list]').first().tap();
  await page.waitForURL(root + 'prompts/');
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  assert.equal(await category.inputValue(), 'creative');
  await page.getByRole('button', { name: 'Search prompts' }).tap();
  await page.getByRole('searchbox').fill(title);
  await page.locator('.post-preview-title mark').first().waitFor();
  await category.selectOption('engineering');
  await page.getByText('0 matches').waitFor();
  await page.getByRole('button', { name: 'Close search' }).tap();
  await category.selectOption('all');
  assert.equal(await group.getAttribute('aria-expanded'), 'false');
  await group.tap();
  assert.equal(await group.getAttribute('aria-expanded'), 'true');
});

test('Prompts and All Desk highlight technology tags independently of titles', async (t) => {
  const { page, root } = await openDesk(t, {}, 'prompts/');
  const { entries } = await (
    await fetch(root + 'search/prompts.v1.json')
  ).json();
  const tag = 'Three.js';
  const tagged = entries.filter((entry) => entry.tags?.includes(tag));
  assert.ok(tagged.length > 0);
  const { href, title, tags } = tagged[0];
  const row = page.locator(`.post-preview[href="${href}"]`);
  assert.deepEqual(await row.locator('.tech-tag').allTextContents(), tags);
  assert.equal(await row.locator('.post-preview-title').textContent(), title);

  async function checkMatches() {
    for (const entry of tagged) {
      const result = page.locator(`.post-preview[href="${entry.href}"]`);
      assert.equal(
        await result.locator('.tech-tag mark').first().textContent(),
        tag,
      );
      assert.doesNotMatch(
        await result.locator('.post-preview-title').textContent(),
        /^Three\.js · /,
      );
    }
  }

  await page.getByRole('button', { name: 'Search prompts' }).click();
  await page.getByRole('searchbox').fill(tag.toLowerCase());
  await checkMatches();
  await page.getByRole('button', { name: 'All Desk' }).click();
  await row.locator('.desk-search-app').waitFor();
  await checkMatches();

  await row.click();
  assert.equal(await page.locator('#article-title').textContent(), title);
  assert.deepEqual(
    await page.locator('.article-meta .tech-tag').allTextContents(),
    tags,
  );
});

test('Prompts links to matching sections and restores the selected link on return', async (t) => {
  const { page, root } = await openDesk(
    t,
    { viewport: { width: 1456, height: 861 } },
    'prompts/',
  );
  const collections = await page
    .locator('.prompt-library .post-preview')
    .count();
  await page.getByRole('button', { name: 'Search prompts' }).click();
  assert.equal(
    await page.locator('.blog-search-total').innerText(),
    `${collections} collections`,
  );
  const input = page.getByRole('searchbox');
  const { entries } = await (
    await fetch(root + 'search/prompts.v1.json')
  ).json();
  const entry = entries.find((entry) => entry.sections.length > 1);
  const { title, slug } = entry.sections[0];
  await input.fill(title);
  const section = page
    .locator('.prompt-matches a')
    .filter({ hasText: title })
    .first();
  await section.press('Enter');
  await page.waitForURL(
    (url) =>
      url.pathname === entry.href &&
      decodeURIComponent(url.hash) === '#' + slug,
  );
  const heading = page.locator('article :target');
  await heading.waitFor();
  assert.equal(await heading.innerText(), title);
  await page.goBack();
  await page.waitForURL(root + 'prompts/');
  await page.locator('.prompt-matches a:focus').waitFor();
  assert.equal(await input.inputValue(), title);
  await input.press('Escape');
  assert.equal(await input.isVisible(), false);
});

test('Blog searches across pages, restores the list and keeps direct article links stable', async (t) => {
  const { page, root } = await openDesk(
    t,
    {
      ...devices['Pixel 7'],
      viewport: { width: 390, height: 640 },
    },
    'blog/',
  );
  const titles = page.locator('.blog-post-title');
  const first = await titles.first().textContent();
  const list = root + 'blog/page/2/';
  await page.locator('a[rel="next"]').click();
  await page.waitForURL(list);
  await page.locator('[data-page-direction="prev"][href]').waitFor();
  const scrollTop = () =>
    page.locator('#main-content').evaluate((el) => el.scrollTop);
  const last = titles.last();
  await last.scrollIntoViewIfNeeded();
  const top = await scrollTop();
  assert.ok(top > 0);
  const search = page.getByRole('searchbox');
  assert.equal(await search.isVisible(), false);
  await page.getByRole('button', { name: 'Search posts' }).tap();
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  await search.fill(first.toLowerCase());
  await titles.first().locator('mark').waitFor();
  assert.equal(await titles.first().textContent(), first);
  assert.equal(await page.locator('.blog-pagination').isVisible(), false);
  await titles.first().click();
  await page.locator('.document-navigation [data-back-to-list]').click();
  await page.waitForURL(list);
  await page.locator('.blog-post-title mark').first().waitFor();
  assert.equal(await search.inputValue(), first.toLowerCase());
  await search.fill('missing post 3bfd11');
  await page.locator('.blog-empty').waitFor();
  await search.press('Escape');
  await page.locator('.blog-pagination').waitFor();
  assert.equal(await scrollTop(), top);
  await last.click();
  await page.locator('.document-frame').waitFor();
  const article = page.url();
  await page.goBack();
  await page.waitForURL(list);
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  await page.waitForFunction(
    () => document.querySelector('.blog-content').scrollTop > 0,
  );
  assert.equal(await scrollTop(), top);
  await page.goto(article);
  assert.equal(
    await page
      .locator('.document-navigation [data-back-to-list]')
      .getAttribute('href'),
    '/desk/blog/',
  );
});

test('returning before article scripts load restores the search and both scroll positions', async (t) => {
  const { page } = await openDesk(
    t,
    { viewport: { width: 390, height: 560 } },
    'blog/page/2/',
  );
  const list = page.url();
  const content = page.locator('.blog-content');
  const top = () => content.evaluate((el) => el.scrollTop);
  const last = page.locator('.blog-post-title').last();
  await page.evaluate(() => document.fonts.ready);
  await last.scrollIntoViewIfNeeded();
  const beforeSearch = await top();
  assert.ok(beforeSearch > 0);
  await page.getByRole('button', { name: 'Search posts' }).click();
  const search = page.getByRole('searchbox');
  await search.fill('Linux');
  await page.locator('.blog-post-title mark').first().waitFor();
  await last.scrollIntoViewIfNeeded();
  const inResults = await top();
  assert.ok(inResults > 0);

  const article = await last.evaluate((link) => link.href);
  const gate = Promise.withResolvers();
  await page.route('**/_astro/*.js', async (route) => {
    if (route.request().frame().url() === article) await gate.promise;
    await route.continue();
  });
  try {
    await last.click({ noWaitAfter: true });
    const back = page.locator('.document-navigation [data-back-to-list]');
    await back.waitFor();
    assert.notEqual(await page.evaluate(() => document.readyState), 'complete');
    await back.click();
    assert.equal(page.url(), list);
  } finally {
    gate.resolve();
  }

  await page.locator('.blog-post-title mark').first().waitFor();
  assert.equal(await search.inputValue(), 'Linux');
  assert.equal(await top(), inResults);
  await search.press('Escape');
  await page.locator('.blog-pagination').waitFor();
  assert.equal(await top(), beforeSearch);
});

test('Blog restores keyboard focus to the article after reading', async (t) => {
  const { page } = await openDesk(
    t,
    {
      viewport: { width: 1280, height: 480 },
    },
    'blog/',
  );
  const toggle = page.getByRole('button', { name: 'Search posts' });
  await toggle.press('Enter');
  const search = page.getByRole('searchbox');
  await search.press('Escape');
  assert.ok(await toggle.evaluate((el) => el === document.activeElement));
  const article = page.locator('.blog-post-title').last();
  await article.press('Enter');
  await page.locator('.document-frame').waitFor();
  await page.goBack();
  await page.locator('.blog-post-title:focus').waitFor();
  assert.ok(await article.evaluate((el) => el === document.activeElement));
});

test('opening search leaves the compact toolbar and list in place', async (t) => {
  const { page, root } = await previewPage(t, chromium, devices['Pixel 7']);
  const list = page.locator('.blog-content');
  for (const [path, width] of [
    ['', 320],
    ['', 390],
    ['', 520],
    ['', 1024],
    ['blog/', 320],
    ['blog/', 390],
    ['blog/', 520],
    ['blog/', 1024],
    ['prompts/', 320],
    ['prompts/', 390],
    ['papers/', 460],
    ['research/', 470],
    ['akernel/', 320],
    ['akernel/', 390],
    ['github/', 525],
    ['brief/', 350],
  ]) {
    await page.setViewportSize({ width, height: 680 });
    await page.goto(root + path);
    await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    const initial = await list.boundingBox();
    await page.locator('.blog-search button').tap();
    const field = page.getByRole('searchbox');
    await field.waitFor();
    assert.ok(
      await field.evaluate((el) => {
        const style = getComputedStyle(el);
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.font = style.fontSize + ' ' + style.fontFamily;
        const padding =
          parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        return (
          el.clientWidth - padding >= ctx.measureText(el.placeholder).width
        );
      }),
      `Search placeholder clipped at ${width}px on /${path}`,
    );
    assert.deepEqual(await list.boundingBox(), initial);
    await page.getByRole('button', { name: 'Close search' }).tap();
    assert.deepEqual(await list.boundingBox(), initial);
  }
});

test('returning from a paper restores the bottom of a short window', async (t) => {
  const { page, root } = await openDesk(
    t,
    {
      viewport: { width: 1280, height: 480 },
    },
    'papers/',
  );
  const list = page.locator('#papers-content');
  const last = list.locator('.post-preview').last();
  await last.scrollIntoViewIfNeeded();
  const top = await list.evaluate((el) => el.scrollTop);
  assert.ok(top > 0);
  await last.click();
  await page.locator('.document-end [data-back-to-list]').click();
  await page.waitForURL(root + 'papers/');
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  assert.equal(await list.evaluate((el) => el.scrollTop), top);
});

async function checkMobileLanding(page, link) {
  const outline = page.locator('.document-outline');
  const hash = await link.evaluate((a) => a.hash);
  await page.waitForURL((url) => url.hash === hash, { waitUntil: 'commit' });
  assert.equal(await outline.getAttribute('open'), null);
  await page.waitForFunction(() => {
    const root = document.scrollingElement;
    const target = document.querySelector(':target');
    if (!target) return false;
    const inset = parseFloat(getComputedStyle(root).scrollPaddingTop);
    const offset = target.getBoundingClientRect().top - inset;
    const remaining = root.scrollHeight - root.clientHeight - root.scrollTop;
    return Math.abs(offset) < 2 || (offset > 0 && remaining < 2);
  });
  const heading = await page.locator(':target').boundingBox();
  const bar = await outline.boundingBox();
  assert.ok(
    heading.y >= bar.y + bar.height && heading.y < page.viewportSize().height,
  );
}

async function checkMobileJump(page, link) {
  await checkMobileLanding(page, link);
  await page.waitForFunction(
    () =>
      document.querySelector('.document-outline [aria-current="location"]')
        ?.hash === document.location.hash,
  );
}

test('mobile Contents reveals the selected heading even if the article module is unavailable', async (t) => {
  const { page, root } = await previewPage(t, webkit, devices['iPhone 13']);
  await page.route('**/_astro/*.js', (route) => route.abort());
  await page.goto(root + 'blog/virtiofs-shared-directories/');
  const outline = page.locator('.document-outline');
  await outline.locator('summary').tap();
  const link = outline.locator('a').nth(4);
  await link.tap();
  await checkMobileLanding(page, link);
});

test('mobile Contents survives focus moving to the article container before click', async (t) => {
  const { page, root } = await previewPage(t, webkit, devices['iPhone 13']);
  await page.goto(root + 'blog/virtiofs-shared-directories/');
  const outline = page.locator('.document-outline');
  await outline.locator('summary').tap();
  const link = outline.locator('a').nth(4);
  // Linux WebKit focuses the link itself. Safari can focus its nearest
  // focusable ancestor on mousedown, before the link receives a click.
  await link.evaluate((a) => {
    a.addEventListener(
      'mousedown',
      (event) => {
        event.preventDefault();
        a.closest('main').focus({ preventScroll: true });
      },
      { once: true },
    );
  });
  await link.tap();
  await checkMobileJump(page, link);
});

test('mobile Contents closes when keyboard focus leaves the menu', async (t) => {
  const { page, root } = await previewPage(t, chromium, devices['Pixel 7']);
  await page.goto(root + 'blog/virtiofs-shared-directories/');
  const outline = page.locator('.document-outline');
  await outline.locator('summary').press('Enter');
  await outline.locator('nav').waitFor();
  await outline.locator('a').last().press('Tab');
  assert.equal(await outline.getAttribute('open'), null);
});

test('iPhone Contents taps position the heading even without native link navigation', async (t) => {
  const { page, root } = await previewPage(t, webkit, devices['iPhone 13']);
  const article = root + 'blog/virtiofs-shared-directories/';
  await page.goto(article);
  await page.evaluate(() => document.fonts.ready);
  const outline = page.locator('.document-outline');
  const link = outline.locator('a').nth(4);

  const jump = async () => {
    await outline.locator('summary').tap();
    // Suppress only the browser's default action after the outline handles the tap.
    await page.evaluate(() =>
      document.addEventListener('click', (event) => event.preventDefault(), {
        once: true,
      }),
    );
    await link.tap();
    await checkMobileJump(page, link);
  };

  await jump();
  // Move away without changing the hash, then select the same heading again.
  await page.evaluate(() => {
    document.scrollingElement.scrollTop = 0;
  });
  await outline.locator('[aria-current]').waitFor({ state: 'detached' });
  await jump();
  await page.goBack();
  assert.equal(page.url(), article);
});

test('loading article scripts keeps an already opened mobile outline usable', async (t) => {
  const { page, root } = await previewPage(t, chromium, devices['Pixel 7']);
  const gate = Promise.withResolvers();
  await page.route('**/_astro/*.js', async (route) => {
    await gate.promise;
    await route.continue();
  });
  const outline = page.locator('.document-outline');
  try {
    await page.goto(root + 'blog/virtiofs-shared-directories/', {
      waitUntil: 'commit',
    });
    await outline.locator('summary').tap();
    await outline.locator('nav').waitFor();
    assert.notEqual(await page.evaluate(() => document.readyState), 'complete');
  } finally {
    gate.resolve();
  }
  await page.waitForLoadState('load');
  assert.ok(await outline.locator('nav').isVisible());
  const link = outline.locator('a').nth(4);
  await link.tap();
  await checkMobileJump(page, link);
});

test('mobile Contents keeps a heading in place as diagrams load until the reader scrolls', async (t) => {
  const { page, root } = await previewPage(t, chromium, devices['Pixel 7']);
  const gate = Promise.withResolvers();
  await page.route('**/_astro/mermaid*.js', async (route) => {
    await gate.promise;
    await route.continue();
  });
  const outline = page.locator('.document-outline');
  const link = outline.locator('a').last();
  const pending = page.locator('pre[data-language="mermaid"]').first();
  try {
    await page.goto(root + 'blog/gvisor-linux-syscall-abi/', {
      waitUntil: 'domcontentloaded',
    });
    // Exercise browsers without automatic scroll anchoring.
    await page.addStyleTag({ content: 'html { overflow-anchor: none }' });
    assert.ok(await pending.isVisible());
    await outline.locator('summary').tap();
    await link.tap();
    await checkMobileJump(page, link);
  } finally {
    gate.resolve();
  }
  await pending.waitFor({ state: 'detached' });
  await checkMobileJump(page, link);

  // Resize once more after the reader has scrolled away from the last section.
  const diagram = page.locator('.mermaid-diagram').first();
  const [before, after] = await diagram.evaluate(async (el) => {
    const root = document.scrollingElement;
    root.scrollTop -= 400;
    const before = root.scrollTop;
    el.style.paddingBottom = '100px';
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    );
    return [before, root.scrollTop];
  });
  assert.equal(after, before);
});

test('the outline keeps the target visible and follows the reader on rotation', async (t) => {
  const { page, root } = await openDesk(t, devices['Pixel 7']);
  await page.goto(root + 'blog/virtiofs-shared-directories/');
  const outline = page.locator('.document-outline');
  assert.equal(await outline.getAttribute('open'), null);
  const body = await page.locator('.article-prose').boundingBox();
  assert.ok(body.y < page.viewportSize().height);
  await outline.locator('summary').click();
  const link = outline.locator('a').nth(4);
  await link.click();
  await checkMobileJump(page, link);
  await page.setViewportSize({ width: 1024, height: 768 });
  await outline.locator('nav').waitFor();
  await page.waitForFunction(() => {
    const top = document.querySelector(':target').getBoundingClientRect().top;
    return top >= 0 && top < 48;
  });
  assert.equal(await link.getAttribute('aria-current'), 'location');
  await outline.locator('a').nth(10).click();
  await page.waitForFunction(
    () =>
      document.querySelector('.document-outline [aria-current]')?.hash ===
      document.location.hash,
  );
});

test('tapping the mobile desktop margin keeps the front window visible', async (t) => {
  const { page } = await openDesk(t, devices['Pixel 7']);
  await page.getByRole('link', { name: 'Research', exact: true }).tap();
  const front = page.locator('[data-app-id="research"]');
  await front.waitFor();
  const { y } = await front.boundingBox();
  await page.touchscreen.tap(12, y - 3);
  assert.equal(await front.isVisible(), true);
  assert.equal(await page.locator('.p9-window:visible').count(), 1);
  await page.getByRole('button', { name: 'Close Research' }).tap();
  await page.locator('[data-app-id="latest"]').waitFor();
});

test('article checks resolve local targets, decode images and catch broken markup', async (t) => {
  const { page, root } = await previewPage(t, chromium, {});
  const article = (body) =>
    page.setContent(
      `<!doctype html><html><body><h1 id="article-title">Title</h1><div class="article-prose">${body}</div></body></html>`,
    );
  await page.goto(root + 'blog/');
  await page.route('**/desk/example/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<h2 id="target">Example</h2>',
    }),
  );
  await article(`<h2 id="test">Test</h2><a href="#test">jump</a>
    <a href="../example/#target">related</a><img src="../favicon.svg" loading="lazy">
    <a href="https://example.invalid/">outside</a>
    <figure class="mermaid-diagram"><svg width="10" height="10"></svg></figure>`);
  assert.equal(await checkArticle(page), 1);
  await article(
    '<h2 id="template">Template</h2><details class="prompt-language"><pre data-language="text"><code>Translation</code></pre></details>',
  );
  await page
    .locator('.article-prose')
    .evaluate((el) => el.classList.add('prompt-prose'));
  await assert.rejects(
    checkArticle(page),
    /Expected one template for "Template", found 0/,
  );
  await article(`<h3 id="jump">Skipped level</h3><h2 id="jump">Duplicate</h2>
    <a href="#missing">bad anchor</a><a href="../example/#missing">other</a>
    <a href="../unknown-page/">missing</a><img src="../missing.png">
    <pre data-language="mermaid">bad diagram</pre><figure class="mermaid-diagram"></figure>`);
  await assert.rejects(checkArticle(page, 100), (error) => {
    for (const text of [
      'Skipped level',
      'Duplicate',
      '#missing',
      '../example/#missing',
      'unknown-page',
      'missing.png',
      'bad diagram',
      'empty Mermaid',
    ])
      assert.ok(error.message.includes(text), error.message);
    return true;
  });
});

test('AKernel keeps the list in place while searching and resetting filters in mobile WebKit', async (t) => {
  const { page, root } = await previewPage(t, webkit, devices['iPhone 13']);
  await page.goto(root + 'akernel/');
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const list = page.locator('#akernel-content');
  const initial = await list.boundingBox();
  await page.getByRole('button', { name: 'Search AKernel' }).tap();
  const input = page.getByRole('searchbox', { name: 'Search AKernel' });
  assert.equal(await input.getAttribute('placeholder'), 'Search AKernel');
  assert.equal(await page.getByRole('button', { name: 'All Desk' }).count(), 0);
  assert.deepEqual(await list.boundingBox(), initial);
  await page.getByRole('button', { name: 'Close search' }).tap();
  await page.getByLabel('Repository', { exact: true }).selectOption('gvisor');
  await page.waitForURL(root + 'akernel/work/?repo=gvisor');
  const first = list.locator('.ak-work').first();
  await first.waitFor();
  const filteredTop = (await first.boundingBox()).y;
  const reset = list.getByRole('link', { name: 'Reset filters' });
  await reset.tap();
  await page.waitForURL(root + 'akernel/work/');
  await reset.waitFor({ state: 'detached' });
  assert.equal((await first.boundingBox()).y, filteredTop);
  assert.equal(
    await page.getByLabel('Repository', { exact: true }).inputValue(),
    '',
  );
});

test('AKernel only shows the reset icon for active filters, regardless of sort order', async (t) => {
  const { page, root } = await openDesk(
    t,
    { viewport: { width: 666, height: 854 } },
    'akernel/timeline/',
  );
  const reset = page.getByRole('link', { name: 'Reset filters' });
  const order = page.locator('.ak-order');
  assert.equal(await order.innerText(), 'Newest');
  assert.equal(await reset.count(), 0);
  await order.click();
  await page.waitForURL(root + 'akernel/timeline/?order=asc');
  await page.getByRole('link', { name: 'Sort newest first' }).waitFor();
  assert.equal(await order.innerText(), 'Oldest');
  assert.equal(await reset.count(), 0);
  await page.getByLabel('Component').selectOption('runtime');
  await reset.locator('svg').waitFor();
  assert.equal(await reset.innerText(), '');
  assert.equal(await order.innerText(), 'Oldest');
  await reset.click();
  await page.waitForURL(root + 'akernel/timeline/?order=asc');
  await reset.waitFor({ state: 'detached' });
  assert.equal(await page.getByLabel('Component').inputValue(), '');
  assert.equal(await order.innerText(), 'Oldest');
});

test('AKernel restores search on the filtered URL after dropping unknown parameters', async (t) => {
  const path = 'akernel/work/?repo=gvisor&component=storage';
  const { page, root } = await openDesk(t, {}, path + '&unknown=value');
  await page.getByRole('button', { name: 'Search AKernel' }).click();
  const input = page.getByRole('searchbox');
  await input.fill('Overlay');
  await page
    .locator('.ak-work a[href$="/blog/gvisor-overlay-mmap-lifetime/"]')
    .click();
  await page.locator('[data-back-to-list]').first().click();
  await page.waitForURL(root + path);
  await page.locator('[data-repository="gvisor"]').waitFor();
  assert.equal(await input.inputValue(), 'Overlay');
  assert.equal(await page.getByLabel('Component').inputValue(), 'storage');
});

test('AKernel icon, shared filters, history, article return and global search', async (t) => {
  const { page, root } = await openDesk(
    t,
    { viewport: { width: 1280, height: 800 } },
    'blog/',
  );
  page.setDefaultTimeout(6000);
  const icon = page.locator('[data-icon-id="akernel"]');
  await icon.dblclick();
  await page.waitForURL(root + 'akernel/');
  const main = page.locator('#akernel-content');
  const toolbar = page.locator('[data-app-id=akernel] .blog-toolbar');
  const repository = toolbar.getByRole('combobox', { name: 'Repository' });
  await main.locator('.ak-article').first().waitFor();
  const articles = await main
    .locator('.ak-article')
    .evaluateAll((links) => links.map((link) => link.href));
  assert.equal(articles.length, new Set(articles).size);
  assert.ok(articles.includes(root + 'blog/gvisor-overlay-mmap-lifetime/'));
  await main.getByRole('link', { name: 'Debugging', exact: true }).click();
  await page.waitForURL(root + 'akernel/work/?work=debugging');
  await main.locator('.ak-work').first().waitFor();
  await main.getByRole('link', { name: 'Reset filters' }).click();
  await page.waitForURL(root + 'akernel/work/');
  await repository.selectOption('gvisor');
  await main.locator('[data-repository="gvisor"]').waitFor();
  const filtered = page.url();
  assert.ok(filtered.endsWith('?repo=gvisor'));
  const queue = main.locator('a[href$="/blog/akernel-dind-mqueue/"]');
  await queue.waitFor();
  await main.getByLabel('Component').selectOption('storage');
  await page.waitForURL(/component=storage/);
  await queue.waitFor({ state: 'detached' });
  await page.goBack();
  await queue.waitFor();
  await page.goForward();
  await queue.waitFor({ state: 'detached' });
  await main.getByLabel('Component').selectOption('');
  await page.waitForURL(filtered);
  await toolbar.getByRole('button', { name: 'Search AKernel' }).click();
  const input = page.getByRole('searchbox');
  await input.fill('#32');
  await queue.waitFor({ state: 'detached' });
  const article = main.locator(
    'a[href$="/blog/gvisor-overlay-mmap-lifetime/"]',
  );
  await article.press('Enter');
  await page.waitForURL(root + 'blog/gvisor-overlay-mmap-lifetime/');
  for (const link of await page.locator('[data-back-to-list]').all()) {
    assert.ok((await link.innerText()).includes('AKernel'));
    assert.equal(await link.evaluate((el) => el.href), filtered);
  }
  await page.locator('[data-back-to-list]').last().click();
  await page.waitForURL(filtered);
  await main.locator('.ak-work a:focus').waitFor();
  assert.equal(await input.inputValue(), '#32');
  assert.equal(await queue.count(), 0);
  await input.press('Escape');
  await queue.waitFor();
  await toolbar.getByRole('link', { name: 'Timeline', exact: true }).click();
  await page.waitForURL(root + 'akernel/timeline/?repo=gvisor');
  const include = main.getByLabel('Include publications');
  if (await include.count()) await include.click();
  await main.locator('.ak-publication a').first().waitFor();
  await main.getByRole('link', { name: 'Sort oldest first' }).click();
  await page.waitForURL(/order=asc/);
  await main.getByRole('link', { name: 'Sort newest first' }).waitFor();
  assert.equal(await repository.inputValue(), 'gvisor');
  await main.locator('.ak-event').first().waitFor();
  const dates = await main
    .locator('.ak-event time')
    .evaluateAll((times) => times.map((time) => time.dateTime.slice(0, 10)));
  assert.deepEqual(dates, dates.toSorted());
  await page.locator('[data-app-id=akernel] .blog-search button').click();
  await input.fill('#32');
  await article.waitFor();
  assert.equal(await queue.count(), 0);
  await input.press('Escape');
  await page.goto(root + 'research/');
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  await page.locator('.blog-search button').click();
  await page.getByRole('button', { name: 'All Desk' }).click();
  await input.fill('AKernel');
  const hit = page.locator('.post-preview[href$="/blog/akernel-dind-mqueue/"]');
  await hit.waitFor();
  const paths = await page
    .locator('.post-preview')
    .evaluateAll((links) => links.map((a) => a.href));
  assert.equal(paths.length, new Set(paths).size);
  assert.ok(paths.includes(root + 'akernel/'));
  await hit.click();
  await page
    .locator('[data-back-to-list]')
    .first()
    .getByText('Research')
    .click();
  await hit.waitFor();
  assert.equal(await input.inputValue(), 'AKernel');
  await page.getByRole('button', { name: 'All Desk', pressed: true }).click();
  assert.equal(await hit.count(), 0);
});

test('AKernel searches visited pages offline without the All Desk catalog', async (t) => {
  const { page, root } = await previewPage(t, chromium, {
    ...devices['Pixel 7'],
    serviceWorkers: 'allow',
  });
  page.setDefaultTimeout(8000);
  await page.goto(root);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.goto(root + 'akernel/work/?repo=akernel&unknown=value');
  await page.locator('[data-repository="akernel"]').waitFor();
  const input = page.getByRole('searchbox');
  await page.getByRole('button', { name: 'Search AKernel' }).tap();
  await input.fill('DinD');
  await page.locator('.ak-work mark').first().waitFor();
  const catalog = root + 'search/desk.v1.json';
  assert.equal(
    await page.evaluate(async (url) => !!(await caches.match(url)), catalog),
    false,
  );
  await page.context().setOffline(true);
  const response = await page.goto(root + 'akernel/work/?repo=gvisor');
  assert.equal(response.status(), 200);
  assert.ok(response.fromServiceWorker());
  await page.locator('[data-repository="gvisor"]').waitFor();
  assert.equal(
    await page.getByLabel('Repository', { exact: true }).inputValue(),
    'gvisor',
  );
  await page.getByLabel('Component').selectOption('storage');
  await page.waitForURL(/component=storage/);
  await page.getByRole('button', { name: 'Search AKernel' }).tap();
  await input.fill('DinD');
  await page.locator('.ak-workspace .blog-empty').waitFor();
  await input.fill('#32');
  await page
    .locator('.ak-work a[href$="/blog/gvisor-overlay-mmap-lifetime/"]')
    .waitFor();
  const missing = await page.goto(root + 'akernel/timeline/');
  assert.equal(missing.status(), 503);

  // All Desk is still available from Latest after opting in online.
  for (const offline of [false, true]) {
    await page.context().setOffline(offline);
    await page.goto(root);
    await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
    await page.locator('.blog-search button').tap();
    await page.getByRole('button', { name: 'All Desk' }).tap();
    await input.fill('#32');
    await page
      .locator('.post-preview[href$="/blog/gvisor-overlay-mmap-lifetime/"]')
      .waitFor();
  }
});
