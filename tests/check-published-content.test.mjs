import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(
  new URL('../scripts/check-published-content.mjs', import.meta.url),
);

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'desk-publication-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const options = { cwd: directory, encoding: 'utf8' };
  const git = (...args) => execFileSync('git', args, options).trim();
  git('init', '--quiet');

  return {
    write(path, text) {
      const file = join(directory, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    },
    move(from, to) {
      const destination = join(directory, to);
      mkdirSync(dirname(destination), { recursive: true });
      renameSync(join(directory, from), destination);
    },
    remove(path) {
      unlinkSync(join(directory, path));
    },
    commit() {
      git('add', '--all');
      git(
        '-c',
        'user.name=Desk Test',
        '-c',
        'user.email=desk-test@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--quiet',
        '-m',
        'Fixture',
      );
      return git('rev-parse', 'HEAD');
    },
    check(base, ...args) {
      const result = spawnSync(
        process.execPath,
        [script, base, ...args],
        options,
      );
      assert.ifError(result.error);
      return result;
    },
  };
}

test('Markdown outside a known collection cannot pass unpublished', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Desk\n');
  const base = repo.commit();
  repo.write('content/misplaced/example.md', '# Example\n');
  repo.commit();
  const result = repo.check(base);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown content collection/);
});

test('a renamed post requires its previous route even when the new page exists', (t) => {
  const repo = fixture(t);
  repo.write('content/blog/original.md', '# Example\n');
  const base = repo.commit();
  repo.move('content/blog/original.md', 'content/blog/research/renamed.md');
  repo.commit();
  repo.write('dist/blog/renamed/index.html', '<h1>Example</h1>');
  const result = repo.check(base);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must preserve \/blog\/original\//);
  repo.write('dist/blog/original/index.html', '<h1>Existing route</h1>');
  const preserved = repo.check(base);
  assert.equal(preserved.status, 0, preserved.stderr);
});

test('a move into assets still requires the original published route', (t) => {
  const repo = fixture(t);
  repo.write('content/blog/original.md', '# Example\n');
  const base = repo.commit();
  repo.move('content/blog/original.md', 'content/blog/assets/original.md');
  repo.commit();
  const result = repo.check(base);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must preserve \/blog\/original\//);
});

test('GitHub project references require a page in the GitHub library', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Desk\n');
  const base = repo.commit();
  repo.write('content/github/workflow.md', '# Workflow\n');
  repo.write(
    'content/github/topics/workflows.md',
    '---\ntitle: Workflows\n---\n',
  );
  repo.commit();
  repo.write('dist/blog/workflow/index.html', '<h1>Blog</h1>');
  const missing = repo.check(base);
  assert.equal(missing.status, 1);
  assert.match(
    missing.stderr,
    /content\/github\/workflow\.md::This entry has no published page/,
  );
  repo.write('dist/github/workflow/index.html', '<h1>Workflow</h1>');
  const published = repo.check(base);
  assert.equal(published.status, 0, published.stderr);
});

test('a GitHub project cannot take the topic index URL', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Desk\n');
  const base = repo.commit();
  repo.write('content/github/topics.md', '# Topics\n');
  repo.commit();
  repo.write('dist/github/topics/index.html', '<h1>Topics</h1>');
  const result = repo.check(base);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GitHub reserves the slug "topics"/);
});

test('topic definitions in both catalogs must use a flat, lowercase Markdown path', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Desk\n');
  const base = repo.commit();
  for (const folder of ['content/github/topics', 'content/blog/topics']) {
    for (const entry of ['nested/workflows.md', 'workflows.MD']) {
      const file = `${folder}/${entry}`;
      repo.write(file, '# Workflows\n');
      repo.commit();
      const result = repo.check(base);
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes(`Found ${entry}`), result.stderr);
      repo.remove(file);
    }
  }
});

test('a changed brief without a built page fails the publication check', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Desk\n');
  const base = repo.commit();
  repo.write('content/briefs/2026/11/2026-11-18.md', '# Daily issue\n');
  repo.commit();
  const result = repo.check(base);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /2026-11-18\.md::This entry has no published page\. Check its filename and route\./,
  );
});

test('paper notes require built pages and retain their original URLs on rename', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Desk\n');
  const base = repo.commit();
  repo.write('content/papers/reading-note.md', '# Reading note\n');
  const original = repo.commit();
  const missing = repo.check(base);
  assert.equal(missing.status, 1);
  assert.match(
    missing.stderr,
    /reading-note\.md::This entry has no published page/,
  );

  repo.write('dist/papers/reading-note/index.html', '<h1>Reading note</h1>');
  const published = repo.check(base);
  assert.equal(published.status, 0, published.stderr);

  repo.move('content/papers/reading-note.md', 'content/papers/renamed.md');
  repo.commit();
  repo.remove('dist/papers/reading-note/index.html');
  repo.write('dist/papers/renamed/index.html', '<h1>Reading note</h1>');
  const renamed = repo.check(original);
  assert.equal(renamed.status, 1);
  assert.match(renamed.stderr, /must preserve \/papers\/reading-note\//);
});

test('prompt category moves preserve flat URLs and reject uncategorized destinations', (t) => {
  const repo = fixture(t);
  repo.write('content/prompts/example.md', '# Example');
  const base = repo.commit();
  repo.move(
    'content/prompts/example.md',
    'content/prompts/creative/example.md',
  );
  repo.write('dist/prompts/example/index.html', 'Example');
  const categorized = repo.commit();
  assert.equal(repo.check(base).status, 0);
  repo.move(
    'content/prompts/creative/example.md',
    'content/prompts/learning/example.md',
  );
  repo.commit();
  assert.equal(repo.check(categorized).status, 0);
  repo.move(
    'content/prompts/learning/example.md',
    'content/prompts/example.md',
  );
  repo.commit();
  assert.match(repo.check(categorized).stderr, /Expected a prompt at/);
});

for (const collection of ['prompts', 'research']) {
  test(`${collection} entries require built pages at their stable URLs`, (t) => {
    const repo = fixture(t);
    repo.write('README.md', '# Desk\n');
    const base = repo.commit();
    const folder =
      collection === 'prompts' ? 'prompts/productivity' : collection;
    repo.write(`content/${folder}/decision-making.md`, '# Decisions\n');
    const original = repo.commit();

    const missing = repo.check(base);
    assert.equal(missing.status, 1);
    assert.match(
      missing.stderr,
      /decision-making\.md::This entry has no published page/,
    );

    repo.write(
      `dist/${collection}/decision-making/index.html`,
      '<h1>Decisions</h1>',
    );
    const published = repo.check(base);
    assert.equal(published.status, 0, published.stderr);

    repo.move(
      `content/${folder}/decision-making.md`,
      `content/${folder}/renamed.md`,
    );
    repo.commit();
    repo.remove(`dist/${collection}/decision-making/index.html`);
    repo.write(`dist/${collection}/renamed/index.html`, '<h1>Decisions</h1>');
    const renamed = repo.check(original);
    assert.equal(renamed.status, 1);
    assert.ok(
      renamed.stderr.includes(`must preserve /${collection}/decision-making/`),
      renamed.stderr,
    );
  });
}

test('a research note cannot take the pagination URL', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Desk\n');
  const base = repo.commit();
  repo.write('content/research/page.md', '# Reading note\n');
  repo.commit();
  const result = repo.check(base);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Research reserves the slug "page"/);
});

test('uppercase Markdown extensions outside assets fail validation', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Desk\n');
  const base = repo.commit();
  repo.write('content/blog/research/example.MD', '# Example\n');
  repo.commit();
  repo.write('dist/blog/example/index.html', '<h1>Example</h1>');
  const result = repo.check(base);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Found research\/example\.MD/);
});

test('correcting an invalid source extension only requires the new route', (t) => {
  const repo = fixture(t);
  repo.write('content/blog/example.MD', '# Example\n');
  const base = repo.commit();
  repo.move('content/blog/example.MD', 'content/blog/research/example.md');
  repo.commit();
  repo.write('dist/blog/example/index.html', '<h1>Example</h1>');
  const result = repo.check(base);
  assert.equal(result.status, 0, result.stderr);
});

test('a deletion and Markdown assets remain outside the publication gate', (t) => {
  const repo = fixture(t);
  repo.write('content/blog/retired.md', '# Retired\n');
  const base = repo.commit();
  repo.remove('content/blog/retired.md');
  repo.write('content/blog/research/assets/example/credits.MD', '# Credits\n');
  repo.write('content/briefs/2026/11/assets/example/credits.MD', '# Credits\n');
  repo.commit();
  const result = repo.check(base);
  assert.equal(result.status, 0, result.stderr);
});

test('AKernel overview changes require every workspace page without a browser', (t) => {
  const repo = fixture(t);
  repo.write('README', 'Test');
  const base = repo.commit();
  repo.write('content/akernel/overview.yaml', 'kind: overview');
  repo.write('dist/akernel/index.html', 'Overview');
  const missing = repo.check(base, '--worktree');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /akernel\/work\/index.html/);
  assert.match(missing.stderr, /akernel\/timeline\/index.html/);
  repo.write('dist/akernel/work/index.html', 'Work');
  repo.write('dist/akernel/timeline/index.html', 'Timeline');
  assert.equal(repo.check(base, '--worktree').status, 0);
});

test('local verification includes untracked posts without changing the committed check', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Desk\n');
  const base = repo.commit();
  repo.write('content/blog/new.md', '# New\n');
  assert.equal(repo.check(base).status, 0);
  assert.equal(repo.check(base, '--worktree').status, 1);
  repo.write('dist/blog/new/index.html', 'new');
  assert.equal(repo.check(base, '--worktree').status, 0);
});

test('AKernel events require their stable timeline anchor even after a rename', (t) => {
  const repo = fixture(t);
  repo.write('README.md', '# Test');
  const base = repo.commit();
  repo.write('content/akernel/events/opened.md', '# Opened');
  repo.write('dist/akernel/timeline/index.html', '<h1>Timeline</h1>');
  assert.equal(repo.check(base, '--worktree').status, 1);
  repo.write(
    'dist/akernel/timeline/index.html',
    '<div id="event-opened"></div>',
  );
  assert.equal(repo.check(base, '--worktree').status, 0);
  const previous = repo.commit();
  repo.move(
    'content/akernel/events/opened.md',
    'content/akernel/events/renamed.md',
  );
  repo.commit();
  repo.write(
    'dist/akernel/timeline/index.html',
    '<div id="event-renamed"></div>',
  );
  assert.match(repo.check(previous).stderr, /event-opened/);
});
