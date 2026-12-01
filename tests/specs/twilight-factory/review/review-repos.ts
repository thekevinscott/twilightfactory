import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';

export type Term = Awaited<ReturnType<typeof startTf>>['term'];

const OLD_SPEC = `import { expect, test } from 'vitest';

test('It keeps the old behaviour', () => {
  expect(1).toBe(1);
});
`;

const NEW_CASE = `
test('It adds a new case', () => {
  const total = 2 + 2;
  expect(total).toBe(4);
});
`;

const NEW_SPEC = `import { describe, expect, it } from 'vitest';

describe('Parsing', () => {
  it('reads a number', () => {
    expect(Number('7')).toBe(7);
  });
  it('rejects junk', () => {
    expect(Number.isNaN(Number('x'))).toBe(true);
  });
});
`;

export const TREE_SPEC = `import { describe, expect, it, test } from 'vitest';

test('stands alone', () => {
  expect(1).toBe(1);
});

describe('Outer', () => {
  describe('Inner', () => {
    it('goes deep', () => {
      expect(2).toBe(2);
    });
  });
  it('stays shallow', () => {
    expect(3).toBe(3);
  });
});
`;

const EXPORT = `I reviewed your code and have the following comments. Please address them.

1. \`src/add.ts:2\` - Name this better
`;

// Commit `reviewed` holds the old spec; a review record covers it; `head` adds tests and src on top.
// origin pushes to a local bare repo, so saving a review needs no network.
export const repo = (extra: Record<string, string> = {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-review-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'tf');
  git('config', 'user.email', 'tf@example.com');
  write('tests/specs/old.test.ts', OLD_SPEC);
  git('add', '.');
  git('commit', '-q', '-m', 'old spec');
  const reviewed = git('rev-parse', 'HEAD');
  write(`reviews/2026-11-01-${reviewed.slice(0, 7)}.md`, `---\ncommit: ${reviewed}\n---\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'review');
  write('tests/specs/old.test.ts', OLD_SPEC + NEW_CASE);
  write('tests/specs/new.test.ts', NEW_SPEC);
  for (const [file, text] of Object.entries(extra)) { write(file, text); }
  write('src/add.ts', 'export const add = (a: number, b: number) =>\n  a + b;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'new tests');
  const head = git('rev-parse', 'HEAD');
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-review-origin-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: bare });
  git('config', 'remote.origin.pushurl', bare);
  return { dir, reviewed, head, bare };
};

// The same tests as repo(), landed on main as PR #5 (a merge), a direct commit, then PR #7 (a squash).
export const prRepo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-review-prs-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (subject: string, files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    git('add', '.');
    git('commit', '-q', '-m', subject);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'tf');
  git('config', 'user.email', 'tf@example.com');
  const reviewed = commit('old spec', { 'tests/specs/old.test.ts': OLD_SPEC });
  commit('review', { [`reviews/2026-11-01-${reviewed.slice(0, 7)}.md`]: `---\ncommit: ${reviewed}\n---\n` });
  git('checkout', '-q', '-b', 'parsing');
  commit('Parse numbers', { 'tests/specs/new.test.ts': NEW_SPEC });
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', 'parsing', '-m', 'Merge pull request #5 from thekevinscott/parsing');
  commit('Add a case to the old spec', { 'tests/specs/old.test.ts': OLD_SPEC + NEW_CASE });
  commit('Show the tree spec (#7)', { 'tests/specs/tree.test.ts': TREE_SPEC });
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { dir };
};

// Stands in for tuicr: records its arguments and prints an export on stdout, as `tuicr --stdout` does.
export const fakeTuicr = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-tuicr-'));
  const script = path.join(dir, 'tuicr');
  writeFileSync(script, `#!/bin/sh\necho "$@" > "${dir}/args"\ncat <<'EOF'\n${EXPORT}EOF\n`);
  chmodSync(script, 0o755);
  return { script, args: () => readFileSync(path.join(dir, 'args'), 'utf8').trim() };
};

// Commands typed during startup are held in the editor, so Enter is pressed until the review opens.
export const openReview = async (terminal, cwd: string, tuicr: string, log?: string, fixture = 'review/save') => {
  const { term } = await startTf(terminal, {
    fixture,
    log,
    cwd,
    cols: 140,
    rows: 40,
    env: { GH_TOKEN: 'gho_review', TF_TUICR: tuicr },
  });
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
  term.write('/review');
  await vi.waitFor(() => {
    term.keyEnter();
    if (term.getByText('New tests').cells.length === 0) { throw new Error('the review has not opened'); }
  });
  return term;
};

// Keys pressed while the range loads do nothing, so wait for the table.
export const openTable = async (terminal, cwd: string, tuicr: string, log?: string) => {
  const term = await openReview(terminal, cwd, tuicr, log);
  await expectTerminal(term.getByText('3 new tests')).toBeVisible();
  return term;
};

export const screen = (term: Term) => term.getBuffer().map(row => row.join('')).join('\n');

export const screenRows = (term: Term) => screen(term).split('\n').map(row => row.trimEnd());
