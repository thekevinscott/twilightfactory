import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const createsPullRequest = ({ url, body }: { url: string; body: string }) =>
  url.endsWith('/graphql') && body.includes('mutation PullRequestCreate');

const asksTheModel = ({ url }: { url: string }) => url.includes('/chat/completions');

// No red issue is open, so the fixer starts. Once it asks the model, the session switches to a fixture that lists #40,
// as if the fixer filed it. The fake model's first turn runs `gh pr create`, its second stops. The proxy keeps no state, so the pull
// request list shows #41 from the start; tf labels it on the first refresh that reads #40 open.
test('The red fixer opens a pull request that tf labels run-ci', async ({ terminal }) => {
  const requests = await proxyRequests();
  startTf(terminal, {
    fixture: 'red-fixer/fixer-pr',
    log: requests.log,
    env: { GH_TOKEN: 'gho_fixer_pr', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '1000', TF_REFRESH_MS: '1000' },
  });
  await requests.next(asksTheModel);
  proxyEnv('red-fixer/fixer-pr-filed', requests.log);
  const create = await requests.next(createsPullRequest);
  expect(JSON.parse(create.body).variables.input).toMatchObject({ headRefName: 'red-7', baseRefName: 'main', body: 'Fixes #40' });
  const label = await requests.next(({ method, url }) => method === 'POST' && url.includes('/issues/41/labels'));
  expect(JSON.parse(label.body)).toEqual({ labels: ['run-ci'] });
}, 30_000);
