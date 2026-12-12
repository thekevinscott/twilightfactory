import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copiedRepos } from '../../../fixture-copy.ts';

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

const commits = new Map<string, { reviewed: string; head: string }>();

// Commit `reviewed` holds the old spec; `head` adds tests and src on top.
export const repo = (extra: Record<string, string> = {}) => {
  const key = `review-repos:${JSON.stringify(extra)}`;
  const dir = copiedRepos(key, 'tf-review-', () => build(key, extra));
  return { dir, ...(commits.get(key) as { reviewed: string; head: string }) };
};

const build = (key: string, extra: Record<string, string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-review-template-'));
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
  commits.set(key, { reviewed, head });
  return dir;
};

// A checkout from gitRepo() whose origin pushes to a bare repo of the test's own, as Mark reviewed needs. `setup` runs
// once a worker on the template, so key must name everything it does.
export const pushingCheckout = (key: string, setup: (cwd: string) => void) => {
  const root = copiedRepos(`pushing-checkout:${key}`, 'tf-review-origin-', () => {
    const template = mkdtempSync(path.join(tmpdir(), 'tf-review-origin-template-'));
    const cwd = path.join(template, 'checkout');
    const bare = path.join(template, 'origin.git');
    cpSync(gitRepo(), cwd, { recursive: true });
    setup(cwd);
    execFileSync('git', ['init', '-q', '--bare', bare]);
    execFileSync('git', ['config', 'remote.origin.pushurl', bare], { cwd });
    return template;
  });
  return { cwd: path.join(root, 'checkout'), bare: path.join(root, 'origin.git') };
};
