/** The main machine's GitHub inputs fail after a deadline instead of hanging (#1596). */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import * as gh from 'twilight-gh';
import { afterEach, expect, test, vi } from 'vitest';
import { mainInputs } from '../../../../packages/twilight-factory/src/current-state.ts';

const REPO = 'api.github.com/repos/thekevinscott/twilightfactory';
const HOUR_MS = 60 * 60 * 1000;

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A passed run sits on aaa and main's head is bbb. GitHub doesn't answer the compare of aaa...bbb until the spec lets it, so the input fails at the deadline, then resolves once GitHub answers (#1596). */
test("The main machine's input GitHub never answers fails within TF_INPUT_WAIT_MS, and resolves once GitHub answers", async () => {
  vi.stubEnv('TF_INPUT_WAIT_MS', '1000');
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-main-deadline-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/run/go-plain', import.meta.url)), dir, { recursive: true });
  const createdAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const run = {
    id: 8,
    status: 'completed',
    conclusion: 'success',
    created_at: createdAt,
    run_started_at: createdAt,
    updated_at: createdAt,
    head_sha: 'aaa',
    display_title: 'Tests (plain)',
    html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/8',
  };
  writeFileSync(path.join(dir, REPO, 'actions/workflows/tests.yml/runs.json'), JSON.stringify({ total_count: 1, workflow_runs: [run] }));
  mkdirSync(path.join(dir, REPO, 'compare'));
  writeFileSync(path.join(dir, REPO, 'compare/aaa...bbb.json'), JSON.stringify({ ahead_by: 1, status: 'ahead' }));
  writeFileSync(path.join(dir, REPO, 'issues.json'), '[]');
  const session = proxySession(dir);
  let answer: () => void = () => undefined;
  const answered = new Promise<void>(resolve => {
    answer = resolve;
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (new URL(url).pathname.includes('/compare/')) {
      await answered;
    }
    return session.fetch(input, init);
  };
  const inputs = mainInputs(gh.client('gho_main_deadline', { request: { fetch } }), 'thekevinscott/twilightfactory', HOUR_MS, () => undefined);
  const ask = inputs.first;
  try {
    const unheard = Promise.race([ask('main.commits_since_run'), sleep(5000, 'still waiting after 5s')]);
    await expect(unheard).rejects.toThrow('no answer from GitHub for main.commits_since_run');
    answer();
    await expect(ask('main.commits_since_run')).resolves.toBe(1);
  } finally {
    answer();
    await inputs.stop();
  }
}, 20_000);
