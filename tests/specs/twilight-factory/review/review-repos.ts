import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';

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
});
`;

// Commit `reviewed` holds the old spec; a review record covers it; `head` adds tests and src on top.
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
  return { dir, reviewed, head };
};

// Commands typed during startup are held in the editor, so Enter is pressed until the review opens.
export const openReview = async (terminal, cwd: string) => {
  const { term } = await startTf(terminal, { fixture: 'review', cwd, cols: 140, rows: 40, env: { GH_TOKEN: 'gho_review' } });
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
  term.write('/review');
  await vi.waitFor(() => {
    term.keyEnter();
    if (term.getByText('j/k scroll').cells.length === 0) { throw new Error('the review has not opened'); }
  });
  return term;
};
