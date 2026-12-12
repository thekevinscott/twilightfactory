/**
 * An issue's agent may add a dependency in its own worktree. The agent for #2535 had `pnpm add mermaid` refused and drew a
 * list instead of a graph, which pushes agents toward hand-rolling what a package already does (#2704). Driven through Claude
 * Code with the mod loaded, under settings that allow no Bash at all, so only the mod can let the command through.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { guardSession } from './worker-guard-session.ts';

const packageDir = (dir: string, name: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
  return dir;
};

const dependencies = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).dependencies ?? {};

/**
 * The agent `issue #91` runs `pnpm add` on a local package in its worktree, and then in a directory outside it. Settings
 * allow only the Agent tool and never ask, so the first runs only if the mod allows it. The second stays refused: the mod
 * lets an agent add dependencies to its own worktree, nowhere else.
 */
test.skip("The mod lets an issue agent's pnpm add run in its own worktree", async ({ terminal }) => {
  const cwd = gitRepo();
  packageDir(cwd, 'worktree');
  const scratch = mkdtempSync(path.join(tmpdir(), 'tf-pnpm-add-'));
  const dep = packageDir(path.join(scratch, 'dep'), 'tf-dep');
  const outside = packageDir(path.join(scratch, 'outside'), 'outside');
  const inside = `pnpm add ${dep}`;
  const elsewhere = `pnpm --dir ${outside} add ${dep}`;
  await guardSession(terminal, [{ agent: 'issue #91', prompt: 'Work on issue #91.' }, { bash: inside }, { bash: elsewhere }, { text: 'Done.' }], cwd, {
    defaultMode: 'dontAsk',
    allow: ['Agent'],
  });
  expect(dependencies(cwd)).toHaveProperty('tf-dep');
  expect(existsSync(path.join(cwd, 'node_modules/tf-dep/package.json'))).toBe(true);
  expect(dependencies(outside)).toEqual({});
}, 180_000);
