import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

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

// Commit `reviewed` holds the old spec; `head` adds tests and src on top.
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
  write('tests/specs/old.test.ts', OLD_SPEC + NEW_CASE);
  write('tests/specs/new.test.ts', NEW_SPEC);
  for (const [file, text] of Object.entries(extra)) {
    write(file, text);
  }
  write('src/add.ts', 'export const add = (a: number, b: number) =>\n  a + b;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'new tests');
  const head = git('rev-parse', 'HEAD');
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { dir, reviewed, head };
};
