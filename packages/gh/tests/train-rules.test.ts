/** Specs for setUpTrainRules, which sets main's branch rules up for trains so tf can switch a repository to merge = "train" by itself (#1801). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const repo = 'owner/name';
const api = 'https://api.github.com';

interface Request {
  method: string;
  url: string;
  body: unknown;
}

const mainRuleset = {
  id: 16_159_010,
  name: 'main',
  target: 'branch',
  source_type: 'Repository',
  source: repo,
  enforcement: 'active',
  conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  bypass_actors: [],
  rules: [
    { type: 'deletion' },
    { type: 'non_fast_forward' },
    { type: 'required_signatures' },
    {
      type: 'pull_request',
      parameters: {
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: false,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_review_thread_resolution: false,
        allowed_merge_methods: ['squash'],
      },
    },
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: false,
        do_not_enforce_on_create: false,
        required_status_checks: [{ context: 'Main is green', integration_id: 15_368 }],
      },
    },
  ],
};

const fakeGitHub = (rulesets: (typeof mainRuleset)[]) => {
  const requests: Request[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    requests.push({ method, url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const path = new URL(url).pathname;
    if (method === 'GET' && path === `/repos/${repo}/rulesets`) {
      return Response.json(rulesets.map(({ rules: _rules, conditions: _conditions, bypass_actors: _bypass, ...summary }) => summary));
    }
    const one = rulesets.find(({ id }) => path === `/repos/${repo}/rulesets/${id}`);
    if (method === 'GET' && one !== undefined) {
      return Response.json(one);
    }
    if (method === 'GET') {
      return Response.json({ message: 'Not Found' }, { status: 404 });
    }
    return Response.json({});
  };
  return { fetch, requests };
};

const writes = (requests: Request[]) => requests.filter(({ method }) => method !== 'GET');

/**
 * The existing ruleset is updated in place, so its other rules survive. tf never writes classic branch protection. The
 * check need not be up to date: a green train lands though main moved since it was built (#2462).
 */
test.skip("It updates main's ruleset to require the train check, not up to date, in place of Main is green, and writes no classic protection", async () => {
  const { fetch, requests } = fakeGitHub([mainRuleset]);
  await gh.setUpTrainRules(gh.client('gho_user', { request: { fetch } }), repo, 'train', [mainRuleset]);
  const { id: _id, source_type: _type, source: _source, ...ruleset } = mainRuleset;
  expect(writes(requests)).toEqual([
    {
      method: 'PUT',
      url: `${api}/repos/${repo}/rulesets/${mainRuleset.id}`,
      body: {
        ...ruleset,
        rules: [
          { type: 'deletion' },
          { type: 'non_fast_forward' },
          { type: 'required_signatures' },
          {
            type: 'pull_request',
            parameters: { ...mainRuleset.rules[3]?.parameters, allowed_merge_methods: ['squash', 'merge'] },
          },
          {
            type: 'required_status_checks',
            parameters: {
              strict_required_status_checks_policy: false,
              do_not_enforce_on_create: false,
              required_status_checks: [{ context: 'train' }],
            },
          },
        ],
      },
    },
    {
      method: 'PATCH',
      url: `${api}/repos/${repo}`,
      body: { allow_merge_commit: true, delete_branch_on_merge: false },
    },
  ]);
  expect(requests.some(({ url }) => url.includes('/protection'))).toBe(false);
});

/** Main is green would block every train, so it goes even when the train check is already there (#1808). */
test.skip('It drops Main is green from a ruleset that already requires the train check (#1808)', async () => {
  const inPlace = {
    ...mainRuleset,
    rules: [
      { ...mainRuleset.rules[3], parameters: { ...mainRuleset.rules[3]?.parameters, allowed_merge_methods: ['merge'] } },
      {
        type: 'required_status_checks',
        parameters: {
          strict_required_status_checks_policy: false,
          do_not_enforce_on_create: false,
          required_status_checks: [{ context: 'Main is green', integration_id: 15_368 }, { context: 'train' }],
        },
      },
    ],
  } as typeof mainRuleset;
  const { fetch, requests } = fakeGitHub([inPlace]);
  await gh.setUpTrainRules(gh.client('gho_user', { request: { fetch } }), repo, 'train', [inPlace]);
  const put = writes(requests).find(({ method }) => method === 'PUT');
  const body = put?.body as { rules: { type: string; parameters?: { required_status_checks?: unknown } }[] } | undefined;
  expect(body?.rules.find(({ type }) => type === 'required_status_checks')?.parameters?.required_status_checks).toEqual([{ context: 'train' }]);
});

/** A repository with no ruleset on main gets a new one. */
test.skip('It creates a ruleset for main when none targets it', async () => {
  const { fetch, requests } = fakeGitHub([]);
  await gh.setUpTrainRules(gh.client('gho_user', { request: { fetch } }), repo, 'train', []);
  expect(writes(requests)[0]).toEqual({
    method: 'POST',
    url: `${api}/repos/${repo}/rulesets`,
    body: {
      name: 'main',
      target: 'branch',
      enforcement: 'active',
      conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
      rules: [
        {
          type: 'pull_request',
          parameters: {
            required_approving_review_count: 0,
            dismiss_stale_reviews_on_push: false,
            require_code_owner_review: false,
            require_last_push_approval: false,
            required_review_thread_resolution: false,
            allowed_merge_methods: ['merge'],
          },
        },
        { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: 'train' }] } },
      ],
    },
  });
  expect(requests.some(({ url }) => url.includes('/protection'))).toBe(false);
});

/**
 * A train lands when its tests pass, even once main has moved, so main must not require branches up to date (#2462). A
 * ruleset that otherwise has every train rule but requires them up to date is not in place: tf turns that off.
 */
test.skip('It turns off up-to-date branches on a ruleset that otherwise has the train rules (#2462)', async () => {
  const strict = {
    ...mainRuleset,
    rules: [
      { ...mainRuleset.rules[3], parameters: { ...mainRuleset.rules[3]?.parameters, allowed_merge_methods: ['merge'] } },
      {
        type: 'required_status_checks',
        parameters: { strict_required_status_checks_policy: true, do_not_enforce_on_create: false, required_status_checks: [{ context: 'train' }] },
      },
    ],
  } as typeof mainRuleset;
  const { fetch, requests } = fakeGitHub([strict]);
  await gh.setUpTrainRules(gh.client('gho_user', { request: { fetch } }), repo, 'train', [strict]);
  const put = writes(requests).find(({ method }) => method === 'PUT');
  const body = put?.body as { rules: { type: string; parameters?: { strict_required_status_checks_policy?: boolean } }[] } | undefined;
  expect(body?.rules.find(({ type }) => type === 'required_status_checks')?.parameters?.strict_required_status_checks_policy).toBe(false);
});
