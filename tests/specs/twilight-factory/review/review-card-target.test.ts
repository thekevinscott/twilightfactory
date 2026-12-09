/**
 * A review card says plainly what it targets: the pull request, the commit or the file, each linked to GitHub (#1503).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { listReviewFiles } from '../../../../packages/twilight-factory/src/review-files.ts';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

type Card = (review: Record<string, unknown>) => string;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const REPO = 'thekevinscott/twilightfactory';
const SHA = `4be0c3e${'0'.repeat(33)}`;

const flag = (extra: Record<string, unknown>) => ({
  hash: 'abcd1234',
  target: 'pr',
  commit: SHA,
  file: null,
  line: null,
  level: 0,
  html: '<p>Changes a machine.</p>',
  source: 'issue #1489',
  created: '2026-12-08T02:12:00.000Z',
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
  repo: REPO,
  pr: null,
  subject: null,
  ...extra,
});

/**
 * Kevin reads a card without opening the TOML, so the target shows as a GitHub link with its number, subject or path,
 * and the old "target" row is gone. Subjects are escaped so commit text can't inject markup.
 */
test('A review card names its pull request, commit or file and links each to GitHub, with source and commit linked too', async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }

  const pr = card(flag({ target: 'pr', pr: { number: 1490, title: 'Card says what it targets' }, subject: 'Add the spec' }));
  expect(pr).toContain(`href="https://github.com/${REPO}/pull/1490"`);
  expect(pr).toContain('#1490');
  expect(pr).toContain('Card says what it targets');
  expect(pr).toContain(`href="https://github.com/${REPO}/issues/1489"`);
  expect(pr).toContain(`href="https://github.com/${REPO}/commit/${SHA}"`);
  expect(pr).not.toMatch(/<dt>target<\/dt>/);

  const commit = card(flag({ target: 'commit', subject: 'Fix the <pane> & more' }));
  expect(commit).toMatch(new RegExp(`<a [^>]*href="https://github.com/${REPO}/commit/${SHA}"[^>]*>[^<]*Fix the &lt;pane&gt; &amp; more`));

  const file = card(flag({ target: 'file', file: 'packages/twilight-factory/src/tests-due.ts', line: 14, source: 'pr #77' }));
  expect(file).toContain(`href="https://github.com/${REPO}/blob/${SHA}/packages/twilight-factory/src/tests-due.ts#L14"`);
  expect(file).toContain('packages/twilight-factory/src/tests-due.ts:14');
  expect(file).toContain(`href="https://github.com/${REPO}/pull/77"`);
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const review = (cwd: string, hash: string, target: string, commit: string) => {
  const dir = path.join(cwd, '.tf', 'review', hash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'comment.toml'),
    `target = "${target}"\ncommit = "${commit}"\nlevel = 2\ncomment = "A guess."\nsource = "issue #1"\ncreated = 2026-12-07T11:30:00Z\n`,
  );
};

/**
 * The card gets its pull request number and title from the merge commit that brought the flagged commit into main. A
 * commit no merge reached gets no subject and no pull request.
 */
test('Listed review files carry the repository, the commit subject and the pull request that merged the commit', async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'tf-review-target-'));
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'Start');
  git(cwd, 'checkout', '-q', '-b', 'issue-12');
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'Add the failing spec');
  const first = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'Other work');
  git(cwd, 'merge', '-q', '--no-ff', 'issue-12', '-m', 'Merge pull request #12 from someone/issue-12', '-m', 'Say what the card targets');
  review(cwd, 'aaaa', 'pr', first);
  review(cwd, 'bbbb', 'commit', first);
  review(cwd, 'cccc', 'pr', '0000000000000000000000000000000000000000');

  const rows = (await listReviewFiles(cwd)) as unknown as Record<string, unknown>[];
  const byHash = Object.fromEntries(rows.map(row => [row.hash, row]));
  expect(byHash.aaaa).toMatchObject({ repo: REPO, subject: 'Add the failing spec', pr: { number: 12, title: 'Say what the card targets' } });
  expect(byHash.bbbb).toMatchObject({ repo: REPO, subject: 'Add the failing spec' });
  expect(byHash.cccc).toMatchObject({ repo: REPO, subject: null, pr: null });
}, 30_000);
