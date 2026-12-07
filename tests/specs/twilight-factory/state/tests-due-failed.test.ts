import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// #1302: a tests_due command that fails shows a fixed label; tf's API carries what it said.
test("A failing tests_due command is a warning in tf's state, with its exit code and output", async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), "tests_due = 'echo nope; exit 1'\n");
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('run/go-plain'), GH_TOKEN: 'gho_due_failed' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  expect(JSON.parse(stdout).warnings).toContainEqual({ kind: 'tests-due', text: 'tests_due failed', exitCode: 1, output: 'nope' });
});
