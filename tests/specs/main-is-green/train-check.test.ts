import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';
import * as script from '../../../.github/scripts/main-is-green.mjs';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const workflow = parse(readFileSync(new URL('../../../.github/workflows/main-is-green.yml', import.meta.url), 'utf8'));

const gateOn = async (labels: string[], ownRun: { status: string; conclusion: string | null }) => {
  const statuses: { sha: string; body: Record<string, unknown> }[] = [];
  const routes: Record<string, (path: string, body: string | undefined) => Response> = {
    'GET /actions/workflows/tests.yml': () => json({ id: 1 }),
    'GET /actions/workflows/tests.yml/runs': () => json({ workflow_runs: [{ id: 9, html_url: 'https://example.com/run', ...ownRun }] }),
    'GET /issues/5/labels': () => json(labels.map(name => ({ name }))),
    'GET /pulls/5/files': () => json([{ filename: 'src/fix.ts' }]),
    'POST /statuses/abc': (path, body) => {
      statuses.push({ sha: path.split('/').at(-1) ?? '', body: JSON.parse(body ?? '{}') });
      return json({}, 201);
    },
  };
  const fetch = async (url: string, init: { method?: string; body?: string } = {}) => {
    const path = new URL(url).pathname.replace('/repos/o/r', '');
    const route = routes[`${init.method ?? 'GET'} ${path}`];
    return route ? route(path, init.body) : json({ message: 'Not Found' }, 404);
  };
  const result = await script.gate?.({
    env: { GH_TOKEN: 't', REPO: 'o/r', PR: '5', HEAD_SHA: 'abc', HEAD_REF: 'issue-5' },
    fetch,
    sleep: async () => undefined,
    now: () => 0,
  });
  return { result, statuses };
};

// Under the train ruleset main requires "Train tests", which train-tests.yml reports only for train heads (#1869).
describe('A run-ci pull request under the train ruleset', () => {
  test('whose own run passed gets the "Train tests" check main requires', async () => {
    const { result, statuses } = await gateOn(['run-ci'], { status: 'completed', conclusion: 'success' });
    expect(result).toMatchObject({ pass: true });
    expect(statuses).toEqual([{ sha: 'abc', body: expect.objectContaining({ state: 'success', context: 'Train tests' }) }]);
    expect(workflow.permissions?.statuses).toBe('write');
  });

  test('whose own run has not passed yet gets no passing "Train tests" check', async () => {
    const { result, statuses } = await gateOn(['run-ci'], { status: 'in_progress', conclusion: null });
    expect(result).toMatchObject({ pass: false });
    expect(statuses.filter(({ body }) => body.state === 'success')).toEqual([]);
  });
});
