import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// In release-due, the last completed run on main (b…) passed, with 3 commits since v2026.11.01-aaaaaaa.
const GREEN = 'b'.repeat(40);

const isRelease = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/releases');

// origin/main holds one file added after the commit a review record covers.
const reviewedRepo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-mod-review-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'protocol.https.allow', 'never');
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git('commit', '-q', '--allow-empty', '-m', 'reviewed');
  const covered = git('rev-parse', 'HEAD');
  mkdirSync(path.join(dir, 'reviews'));
  writeFileSync(path.join(dir, 'reviews/first.md'), `---\ncommit: ${covered}\n---\n`);
  writeFileSync(path.join(dir, 'added.txt'), 'a line nobody has reviewed\n');
  git('add', '.');
  git('commit', '-q', '-m', 'unreviewed');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
};

const start = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log, next } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/release-due', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: reviewedRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/tests running \(plain\)\s+review [▱▰]+ \d+\/\d+\s+release due/)).toBeVisible({ timeout: 15_000 });
  return { term, log, next };
};

// The focus ring draws its element in reverse video. Read by cell, since the emoji ahead of it on the row is two cells wide.
const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: 160 }, (__, col) => term._getCharAt(row, col)).filter(cell => cell.reverse).map(cell => cell.data).join(''),
  );

test('It shows the review bar and the release button on the status row, beside the state of main', async ({ terminal }) => {
  const { term } = await start(terminal);
  await expectTerminal(term.getByText(/review [▱▰]+ 1\/\d+/)).toBeVisible();
});

test('Enter on the review bar opens the review site\'s URL, and back closes it', async ({ terminal }) => {
  const { term } = await start(terminal);
  // ctrl+x tab gives the pane the keys and rings the first issue; Up rings the status, and right walks the row.
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review [▱▰]+ 1\/\d+$/));
  term.write('\r');
  await expectTerminal(term.getByText(/http:\/\/localhost:\d+\//)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('+a line nobody has reviewed').cells).toHaveLength(0);
  // The ring starts on the way back.
  term.write('\r');
  await expectTerminal(term.getByText(/http:\/\/localhost:\d+\//)).notToBeVisible();
  await expectTerminal(term.getByText(/review [▱▰]+ 1\/\d+/)).toBeVisible();
});

test('Enter on the release button asks first, and confirming cuts a GitHub Release at the last green commit', async ({ terminal }) => {
  const { term, log, next } = await start(terminal);
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContain('release due');
  term.write('\r');
  await expectTerminal(term.getByText(/Release bbbbbbb as v\d{4}\.\d{2}\.\d{2}-bbbbbbb\?/)).toBeVisible();
  await expectTerminal(term.getByText('3 commits since v2026.11.01-aaaaaaa')).toBeVisible();
  expect(requestLog(log).filter(isRelease)).toEqual([]);
  // The dialog takes no keys for a moment after it shows: Down until the ring leaves Release, then back up to it.
  await expect.poll(() => {
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the whole screen.
    const moved = term._getScreenText().includes('❯ 2. Cancel');
    if (!moved) { term.write('\x1b[B'); }
    return moved;
  }, { interval: 200 }).toBe(true);
  // An Enter after a quick Down and Up is dropped: let the Down land first.
  await new Promise(resolve => {
    setTimeout(resolve, 300);
  });
  term.write('\x1b[A');
  await expectTerminal(term.getByText('❯ 1. Release')).toBeVisible();
  term.write('\r');
  const release = JSON.parse((await next(isRelease)).body);
  expect(release.target_commitish).toBe(GREEN);
  expect(release.tag_name).toMatch(/^v\d{4}\.\d{2}\.\d{2}-bbbbbbb$/);
});
