import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';

export function scopeFor(files) {
  if (!files.length) return 'full';
  if (
    files.every((file) => /^(?:README\.md|AGENTS\.md|docs\/.+\.md)$/.test(file))
  )
    return 'docs';
  if (
    files.every(
      (file) =>
        /^content\/.+\.md$/.test(file) ||
        /^content\/.+\/assets\/.+\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(
          file,
        ),
    )
  )
    return 'content';
  return 'full';
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function changedFiles(base, local) {
  // A move out of a fast path must include the old path in classification.
  const tracked = git(
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    base,
    ...(local ? [] : ['HEAD']),
    '--',
  );
  const untracked = local
    ? git('ls-files', '--others', '--exclude-standard', '-z')
    : '';
  return (tracked + untracked).split('\0').filter(Boolean);
}

function run(command, ...args) {
  const label = [command, ...args.slice(0, 3)].join(' ');
  console.log(process.env.GITHUB_ACTIONS ? '::group::' + label : label);
  try {
    execFileSync(command, args, { stdio: 'inherit' });
  } finally {
    if (process.env.GITHUB_ACTIONS) console.log('::endgroup::');
  }
}

function verify() {
  const local = !process.env.GITHUB_ACTIONS;
  const base = local
    ? git('merge-base', process.argv[2] || 'origin/main', 'HEAD').trim()
    : process.env.BASE_SHA;
  const files = base ? changedFiles(base, local) : [];
  const scope =
    local || process.env.GITHUB_EVENT_NAME === 'pull_request'
      ? scopeFor(files)
      : 'full';
  console.log('Verification scope:', scope);
  if (!local)
    appendFileSync(process.env.GITHUB_OUTPUT, 'scope=' + scope + '\n');

  if (scope === 'full') {
    run('pnpm', 'format:check');
    run('pnpm', 'lint');
  } else {
    const markdown = files.filter(
      (file) => file.endsWith('.md') && existsSync(file),
    );
    if (markdown.length)
      run('pnpm', 'exec', 'prettier', '--check', '--', ...markdown);
    if (scope === 'docs') return;
  }
  run('pnpm', 'check');
  run('pnpm', 'build');
  if (base)
    run(
      'node',
      'scripts/check-published-content.mjs',
      base,
      ...(local ? ['--worktree'] : []),
    );
  if (scope === 'content') {
    run('node', '--test', 'tests/check-published-content.test.mjs');
    return;
  }
  run('pnpm', 'test');
  if (!local)
    run(
      'pnpm',
      'exec',
      'playwright',
      'install',
      '--with-deps',
      '--only-shell',
      'chromium',
      'webkit',
    );
  run('pnpm', 'test:pwa');
}

if (import.meta.main) verify();
