import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';

// Pin the launcher and its dependencies together so a new deployment can
// finish installing before the active worker releases the previous shell.
export function offlineShell() {
  const imports = new Map();
  let publicRoot;
  return {
    name: 'desk-offline-shell',
    hooks: {
      'astro:config:setup'({ config, updateConfig }) {
        publicRoot = new URL(config.base.replace(/\/?$/, '/'), config.site);
        updateConfig({
          vite: {
            plugins: [
              {
                name: 'desk-launch-imports',
                applyToEnvironment: (environment) =>
                  environment.name === 'client',
                generateBundle(_, bundle) {
                  for (const item of Object.values(bundle)) {
                    if (item.type === 'chunk')
                      imports.set(item.fileName, [
                        ...item.imports,
                        ...item.dynamicImports,
                        ...item.viteMetadata.importedAssets,
                        ...item.viteMetadata.importedCss,
                      ]);
                  }
                },
              },
            ],
          },
        });
      },
      async 'astro:build:done'({ dir }) {
        const catalogs = {};
        const paths = new Set([
          './',
          'blog/',
          'latest/',
          'offline.html',
          'manifest.webmanifest',
          'favicon.svg',
        ]);
        const manifest = JSON.parse(
          await readFile(new URL('manifest.webmanifest', dir)),
        );
        for (const icon of manifest.icons)
          paths.add(icon.src.replace(/^\.\//, ''));
        paths.add('icons/desk-180.png');

        const assetRoot = new URL('_astro/', publicRoot);
        const digest = createHash('sha256');
        for (const name of (await readdir(new URL('search/', dir))).sort()) {
          if (!name.endsWith('.json')) continue;
          const path = 'search/' + name;
          const bytes = await readFile(new URL(path, dir));
          catalogs[path] =
            'sha256-' + createHash('sha256').update(bytes).digest('base64');
          digest.update(path).update(bytes);
        }
        for (const path of paths) {
          const file = new URL(
            path.endsWith('/') ? path + 'index.html' : path,
            dir,
          );
          const bytes = await readFile(file);
          if (path.endsWith('/')) {
            const pageUrl = new URL(path, publicRoot);
            for (const match of bytes
              .toString()
              .matchAll(/(?:src|href|component-url|renderer-url)="([^"]+)"/g)) {
              const url = new URL(match[1], pageUrl);
              if (url.href.startsWith(assetRoot.href))
                paths.add(url.pathname.slice(publicRoot.pathname.length));
            }
          }
          digest.update(path).update(bytes);
          if (path.endsWith('.js') && !imports.has(path))
            throw new Error(`Missing build dependencies for ${path}`);
          for (const dependency of imports.get(path) ?? [])
            paths.add(dependency);
          if (path.endsWith('.css')) {
            for (const match of bytes
              .toString()
              .matchAll(/url\(["']?([^)'"]+)["']?\)/g)) {
              const asset = new URL(match[1], new URL(path, publicRoot));
              if (asset.href.startsWith(publicRoot.href))
                paths.add(asset.href.slice(publicRoot.href.length));
            }
          }
        }

        const worker = await readFile(
          new URL('../src/pwa/desk-sw.js', import.meta.url),
          'utf8',
        );
        const shell = {
          catalogs,
          revision: digest.digest('hex').slice(0, 16),
          paths: [...paths],
        };
        await writeFile(
          new URL('desk-sw.js', dir),
          `const deskShell = ${JSON.stringify(shell)};\n${worker}`,
        );
      },
    },
  };
}
