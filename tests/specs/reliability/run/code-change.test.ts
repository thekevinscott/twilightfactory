/**
 * `tf run` picks up new code by exiting when its build on disk changes (#597). Each test runs a copy of tf's build, so it can change the code without touching the one other specs run.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const pkg = fileURLToPath(new URL('../../../../packages/twilight-factory', import.meta.url));

// tf's build in a folder of the test's own, so the spec can change tf's code without touching the one other specs run.
const tfCopy = () => {
  const copy = mkdtempSync(path.join(tmpdir(), 'tf-code-'));
  for (const entry of ['.dirsql.toml', 'dist', 'docs', 'package.json']) {
    cpSync(path.join(pkg, entry), path.join(copy, entry), { recursive: true });
  }
  symlinkSync(path.join(pkg, 'node_modules'), path.join(copy, 'node_modules'));
  return copy;
};

/** The Claude Code mod starts `tf run` again on its next refresh, so a loop that exits cleanly on new code then runs the new code (#597). */
test.skip('tf run exits once its code on disk changes, so it is started again on the new code', async () => {
  const copy = tfCopy();
  const requests = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('pr-pane/recent', requests.log), GH_TOKEN: 'gho_run', XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn('node', [path.join(copy, 'dist/cli.js'), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const exited = new Promise<number | null>(resolve => {
    child.on('exit', code => resolve(code));
  });
  await expect.poll(() => output, { timeout: 15_000 }).toMatch(/^main: /m);
  appendFileSync(path.join(copy, 'dist/status-row.js'), '\n// rebuilt\n');
  expect(await exited).toBe(0);
  expect(output).toMatch(/^tf: exiting: its code changed$/m);
}, 30_000);
