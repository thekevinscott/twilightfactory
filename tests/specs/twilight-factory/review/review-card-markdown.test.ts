/**
 * #1928, Kevin: "Markdown files in review should by default render as markdown." A review card shows a markdown file
 * rendered, with a toggle back to its line diff so changed lines can still be found.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { reviewDiff } from '../../../../packages/twilight-factory/src/review-files.ts';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

interface Line {
  kind: 'add' | 'del' | 'ctx';
  old: number | null;
  new: number | null;
  text: string;
}
interface DiffFile {
  path: string;
  hunks: { oldStart: number; newStart: number; lines: Line[] }[];
  lines: string[];
  markdown?: string;
  view?: 'diff' | 'markdown';
}

type Card = (review: Record<string, unknown>, files?: DiffFile[], merge?: string | null, mergedPr?: unknown, options?: { full?: boolean }) => string;
const load = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const commitAs = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const flag = (cwd: string, hash: string, toml: string) => {
  const dir = path.join(cwd, '.tf', 'review', hash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), toml);
};

/** The review diff renders a changed markdown file to HTML as it stands at the flag's commit; other files get none. */
test("A flag's diff carries a markdown file's rendered HTML at the commit, and nothing for other files", async () => {
  const cwd = gitRepo();
  const git = (...args: string[]) => commitAs(cwd, ...args);
  writeFileSync(path.join(cwd, 'notes.md'), '# Guide\n');
  writeFileSync(path.join(cwd, 'a.ts'), 'a\n');
  git('add', '.');
  git('commit', '-q', '-m', 'before');
  writeFileSync(path.join(cwd, 'notes.md'), '# Guide\n\nSome *words*.\n');
  writeFileSync(path.join(cwd, 'a.ts'), 'a2\n');
  git('commit', '-q', '-am', 'after');
  const commit = git('rev-parse', 'HEAD');
  flag(cwd, 'cccc', `target = "commit"\ncommit = "${commit}"\nlevel = 3\ncomment = "A shortcut."\n`);

  const { files } = await reviewDiff(cwd, 'cccc');
  const notes = files.find(file => file.path === 'notes.md') as DiffFile | undefined;
  expect(notes?.markdown ?? '').toMatch(/<h1[^>]*>Guide<\/h1>/);
  expect(notes?.markdown ?? '').toMatch(/<em>words<\/em>/);
  expect(files.find(file => file.path === 'a.ts')).not.toHaveProperty('markdown');
}, 30_000);

/** The card shows the rendered markdown in place of its diff lines, with a button to switch to the line diff. */
test('A review card renders a markdown file by default, and a toggle shows its line diff', async () => {
  const card = await load();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }
  const review = {
    hash: 'cccc',
    target: 'commit',
    commit: 'abcdef12',
    file: null,
    line: null,
    level: 3,
    html: '<p>A shortcut.</p>',
    source: 'issue #1928',
    created: null,
    images: [],
    reviewed: false,
    reviewedBy: null,
    reviewedOn: null,
    pending: false,
  };
  const file: DiffFile = {
    path: 'notes.md',
    hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: 'add', old: null, new: 1, text: 'Some *words*.' }] }],
    lines: ['Some *words*.'],
    markdown: '<p>Some <em>words</em>.</p>',
  };

  // A commit flag's card keeps its diff collapsed until expanded (#1950).
  const rendered = card(review, [file], null, null, { full: true });
  expect(rendered).toMatch(/<article class="markdown">\s*<p>Some <em>words<\/em>.<\/p>/);
  expect(rendered).not.toMatch(/<tr class="add"/);
  expect(rendered).toMatch(/<button[^>]*data-view="diff"[^>]*data-file="0"/);

  const diff = card(review, [{ ...file, view: 'diff' }], null, null, { full: true });
  expect(diff).toMatch(/<tr class="add"[^>]*>[\s\S]*?Some \*words\*\./);
  expect(diff).not.toMatch(/<article class="markdown">/);
  expect(diff).toMatch(/<button[^>]*data-view="markdown"[^>]*data-file="0"/);
});
