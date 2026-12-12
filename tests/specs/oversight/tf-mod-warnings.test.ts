/**
 * Warnings from tf show on the status row: a GitHub rate limit pause, and problems in tf's config (#594).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const REPO = 'api.github.com/repos/thekevinscott/twilightfactory';
const LIMITED = [
  `${REPO}/actions/workflows/tests.yml/runs`,
  `${REPO}/actions/workflows/tests.yml`,
  `${REPO}/issues`,
  `${REPO}/pulls`,
  `${REPO}/commits/HEAD`,
  'api.github.com/graphql',
];

// Every endpoint tf reads answers GitHub's primary rate limit.
const rateLimited = (reset: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-mod-rate-limit-'));
  for (const endpoint of LIMITED) {
    const base = path.join(dir, endpoint);
    mkdirSync(path.dirname(base), { recursive: true });
    writeFileSync(`${base}.403.json`, JSON.stringify({ message: 'API rate limit exceeded for user ID 248217931.' }));
    writeFileSync(
      `${base}.403.headers.json`,
      JSON.stringify({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }),
    );
  }
  return dir;
};

const start = async (terminal: Parameters<typeof startClaude>[0], fixture: string, cwd = gitRepo()) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv(fixture, log), GH_TOKEN: 'gho_mod', TZ: 'UTC' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return term;
};

/**
 * Every endpoint tf reads answers with the primary rate limit. The row shows the pause and the reset time, so Kevin knows
 * when tf resumes.
 */
test.skip("It shows tf's pause on a GitHub rate limit in the status row", async ({ terminal }) => {
  const reset = Math.ceil(Date.now() / 1000) + 3600;
  const hhmm = new Date(reset * 1000).toISOString().slice(11, 16);
  const term = await start(terminal, rateLimited(reset));
  await expectTerminal(term.getByText(`⏸ GitHub rate limit · resets ${hhmm}`)).toBeVisible({ timeout: 15_000 });
});

/** An unknown key in .twilightfactory.toml shows as a ⚠ beside main's state rather than failing silently. */
test.skip("It shows a warning from tf's config after the state of main", async ({ terminal }) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), 'colour = "blue"\n');
  const term = await start(terminal, 'pr-pane/recent', cwd);
  await expectTerminal(term.getByText(/tests running \(plain\) · ⚠ \.twilightfactory\.toml: unknown key colour/)).toBeVisible({ timeout: 15_000 });
});
