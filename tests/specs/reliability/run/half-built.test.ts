/**
 * `tf run` recovers from a half-built tree. An after_pull that failed partway left one package rebuilt and another not, and the loop crashed on every start (#1176). Each test breaks a copy of tf's build, not the one other specs run.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const pkg = fileURLToPath(new URL('../../../../packages/twilight-factory', import.meta.url));

// tf's build in a folder of the test's own, so the spec can break tf's code without touching the one other specs run.
const tfCopy = () => {
  const copy = mkdtempSync(path.join(tmpdir(), 'tf-code-'));
  for (const entry of ['.dirsql.toml', 'dist', 'docs', 'package.json']) {
    cpSync(path.join(pkg, entry), path.join(copy, entry), { recursive: true });
  }
  symlinkSync(path.join(pkg, 'node_modules'), path.join(copy, 'node_modules'));
  return copy;
};

/** A named import of a missing member fails at load. tf runs after_pull before it exits, so the next start finds a full build (#1176). */
test.skip('tf run that fails to load its code runs after_pull before it exits', async () => {
  const copy = tfCopy();
  writeFileSync(path.join(copy, 'dist/run.js'), 'import { notBuiltYet } from "twilight-gh";\nexport const run = () => notBuiltYet;\n');
  const repo = gitRepo();
  writeFileSync(path.join(repo, '.twilightfactory.toml'), 'after_pull = "touch rebuilt"\n');
  const child = spawn('node', [path.join(copy, 'dist/cli.js'), 'run'], { cwd: repo, env: { ...process.env, GH_TOKEN: 'gho_run' }, stdio: 'ignore' });
  const code = await new Promise<number | null>(resolve => {
    child.on('exit', resolve);
  });
  expect(code).not.toBe(0);
  expect(existsSync(path.join(repo, 'rebuilt'))).toBe(true);
}, 30_000);

/** A namespace import loads even when the member is missing, so the crash comes on the loop's first tick instead (#1174). after_pull must run there too. */
test.skip('tf run that crashes on its first tick runs after_pull before it exits', async () => {
  const copy = tfCopy();
  writeFileSync(
    path.join(copy, 'dist/run.js'),
    'import * as gh from "twilight-gh";\nexport const run = () => {\n  setInterval(() => undefined, 1000);\n  void (async () => { await Promise.resolve(); gh.notBuiltYet(); })();\n};\n',
  );
  const repo = gitRepo();
  writeFileSync(path.join(repo, '.twilightfactory.toml'), 'after_pull = "touch rebuilt"\n');
  const child = spawn('node', [path.join(copy, 'dist/cli.js'), 'run'], { cwd: repo, env: { ...process.env, GH_TOKEN: 'gho_run' }, stdio: 'ignore' });
  const code = await new Promise<number | null>(resolve => {
    child.on('exit', resolve);
  });
  expect(code).not.toBe(0);
  expect(existsSync(path.join(repo, 'rebuilt'))).toBe(true);
}, 30_000);
