import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scopeFor } from '../scripts/verify.mjs';

test('article Markdown and article images take the content path', () => {
  assert.equal(
    scopeFor([
      'content/blog/nested/post.md',
      'content/blog/nested/assets/post/a b.png',
    ]),
    'content',
  );
  assert.equal(scopeFor(['content/github/topics/topic.md']), 'content');
  assert.equal(scopeFor(['content/papers/assets/paper/image.webp']), 'content');
});

test('only repository documentation takes the format-only path', () => {
  assert.equal(
    scopeFor(['AGENTS.md', 'README.md', 'docs/content-workflow/blog.md']),
    'docs',
  );
});

test('unknown, empty and mixed changes fall back to full verification', () => {
  for (const path of [
    'src/app.ts',
    'tests/fixtures/content/blog/post.md',
    'docs/tool.js',
    'content/blog/assets/post/tool.js',
    'content/blog/config.json',
    'package.json',
    '.github/workflows/ci.yml',
    'other.md',
  ]) {
    assert.equal(scopeFor([path]), 'full', path);
    assert.equal(scopeFor([path, 'content/blog/post.md']), 'full', path);
  }
  assert.equal(scopeFor(['README.md', 'content/blog/post.md']), 'full');
  assert.equal(scopeFor([]), 'full');
});
