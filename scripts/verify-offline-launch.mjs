/* global caches, document, innerWidth */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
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
    await first.getByRole('main', { name: 'Blog' }).waitFor();
    assert.equal(first.url(), root);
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
    assert.ok(await reopened.getByRole('main', { name: 'Blog' }).isVisible());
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
    const missing = await reopened.goto(root + 'papers/');
    assert.equal(missing.status(), 503);
    assert.equal(await reopened.locator('h1').innerText(), 'Offline');
    assert.deepEqual(errors, []);
  });
}

test('the Research index can reopen offline after a visit', async (t) => {
  const server = await preview({
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const path = `http://127.0.0.1:${server.port}/desk/research/`;

  await page.goto(path);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.reload();
  await page.waitForFunction(async (url) => !!(await caches.match(url)), path);
  await page.context().setOffline(true);

  const response = await page.reload();
  assert.equal(response.status(), 200);
  assert.equal(response.fromServiceWorker(), true);
  await page.locator('.p9-desktop[data-viewport-ready="true"]').waitFor();
  assert.ok(
    await page.getByRole('main', { name: 'Research', exact: true }).isVisible(),
  );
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

  await page
    .getByRole('navigation', { name: 'GitHub navigation' })
    .getByRole('link', { name: 'Blog', exact: true })
    .click();
  await page.waitForURL(root + 'blog/');
  await page.locator('#main-content .blog-post-row').first().waitFor();
  await columns();
});
