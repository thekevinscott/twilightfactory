/** `tf write` with no loop running (#1541). */
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

/** A session opened before its loop is up must still claim and start agents. The mod reads exit 2 as allowed, so this exit code is a contract with it. */
test.skip('tf write exits 2 and says so when no loop answers', () => {
  const env = { ...process.env, XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')) };
  const write = spawnSync(cli[0], [...cli.slice(1), 'write', 'agent', '--session', '1'], { cwd: gitRepo(), env, encoding: 'utf8' });
  expect(write.stderr).toBe('tf: no loop answers for thekevinscott/twilightfactory\n');
  expect(write.status).toBe(2);
});
