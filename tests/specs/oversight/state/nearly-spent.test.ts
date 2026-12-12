/**
 * `tf state` near the GitHub rate limit (#724). Every answer says 50 calls are left for the hour, which the loop would pace to about one a minute.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// Every GitHub answer says 50 calls are left for the hour to the reset, a fifth of which tf's loop would pace to
// about one call a minute.
const nearlySpent = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-state-spent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/tf-mod/issue-states', import.meta.url)), dir, { recursive: true });
  const reset = Math.ceil(Date.now() / 1000) + 3600;
  const headers = { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '50', 'x-ratelimit-reset': String(reset) };
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' });
  for (const file of files) {
    if (file.endsWith('.json')) {
      writeFileSync(path.join(dir, file.replace(/\.json$/, '.headers.json')), JSON.stringify(headers));
    }
  }
  return dir;
};

/** The Claude Code mod gives `tf state` 30s. A paced read outlasts that and the mod shows nothing (#724). */
test.skip('It answers with few GitHub calls left instead of pacing them', async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(nearlySpent()), GH_TOKEN: 'gho_state_spent' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8', timeout: 15_000 });
  const { repo, issues } = JSON.parse(stdout);
  expect(repo).toBe('thekevinscott/twilightfactory');
  expect(issues.length).toBeGreaterThan(0);
}, 30_000);
