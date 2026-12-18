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

const timings = [];

export function timingSummary(scope, steps, elapsed) {
  const seconds = (ms) => (ms / 1000).toFixed(2) + ' s';
  return [
    '### Desk verification · ' + scope,
    '',
    '| Command | Result | Duration |',
    '| --- | --- | ---: |',
    ...steps.map(
      ({ label, result, duration }) =>
        `| \`${label}\` | ${result} | ${seconds(duration)} |`,
    ),
    '',
    '**Total verification time** ' + seconds(elapsed),
    '',
  ].join('\n');
}

function run(command, ...args) {
  const label = [
    command,
    ...args.slice(0, command === 'node' ? (args[0] === '--test' ? 2 : 1) : 3),
  ].join(' ');
  const start = performance.now();
  let result = 'Failed';
  console.log(process.env.GITHUB_ACTIONS ? '::group::' + label : label);
  try {
    execFileSync(command, args, { stdio: 'inherit' });
    result = 'Passed';
  } finally {
    timings.push({ label, result, duration: performance.now() - start });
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

  const start = performance.now();
  try {
    runChecks(scope, files, base, local);
  } finally {
    const summary = timingSummary(scope, timings, performance.now() - start);
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
}

function runChecks(scope, files, base, local) {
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
  if (!local && base && !existsSync('/usr/bin/google-chrome'))
    run('pnpm', 'exec', 'playwright', 'install', '--only-shell', 'chromium');
  if (base)
    run(
      'node',
      'scripts/check-published-content.mjs',
      base,
      '--render',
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
