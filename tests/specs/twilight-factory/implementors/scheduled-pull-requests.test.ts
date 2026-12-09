/**
 * A scheduled run's pull request is looked up in gh's issue-to-PR map, which reads again only after a pull request event, never per tick (#1468).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import * as gh from '../../../../packages/gh/src/index.ts';
import { scheduledStep } from '../../../../packages/twilight-factory/src/scheduled-agents.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

const STATE_FILE = '.state/scheduled/agent.json';
const QA = { name: 'qa', cron: '0 3 * * *', label: 'qa' };

/** Three ticks with the run's PR open send no `head=` pull list and only the one map read. Per-tick reads would spend the rate limit tf shares with every agent. */
test("While a run's pull request is open, its ticks read no pull request list of their own", async () => {
  const { cwd } = checkout();
  const nodes: { number: number; headRefName: string; headRefOid: string; [key: string]: unknown }[] = [];
  const github = fakeGitHub(({ url, body }) => {
    if (url.includes('head=')) {
      return nodes.map(node => ({ number: node.number, state: 'open', merged_at: null, head: { ref: node.headRefName, sha: node.headRefOid } }));
    }
    if (!url.endsWith('/graphql')) {
      return [];
    }
    const query = String(body?.query);
    const aliases = [...query.matchAll(/(?<alias>\w+):\s*pullRequests\(/g)].map(match => match.groups?.alias ?? '');
    return { data: { repository: Object.fromEntries(aliases.map(alias => [alias, { nodes }])) } };
  });
  const events = new gh.GH({ github: github.github, repo, interval: 60_000 });
  const pullRequests = gh.issuePullRequestMap(events, github.github, repo);
  const context = { github: github.github, repo, cwd, pullRequests, launch: () => () => Promise.resolve(), failing: async () => false };
  const step = (now: number) => scheduledStep(context, QA, now);

  const dir = path.join(cwd, '.worktrees', 'agent-qa');
  await step(Date.parse('2026-12-05T04:00:00Z'));
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the README');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/agent-qa');
  git(dir, 'fetch', '-q', 'origin', 'agent-qa:refs/remotes/origin/agent-qa');
  const head = git(dir, 'rev-parse', 'HEAD');
  nodes.push({
    number: 40,
    url: 'https://github.com/owner/name/pull/40',
    headRefName: 'agent-qa',
    headRefOid: head,
    merged: false,
    closed: false,
    isDraft: false,
    closingIssuesReferences: { nodes: [] },
  });
  const stateFile = path.join(dir, STATE_FILE);
  writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), state: 'complete', tries: 1 }));

  const before = github.requests.length;
  for (const hour of [5, 6, 7]) {
    expect(await step(Date.parse(`2026-12-07T0${hour}:00:00Z`))).not.toBe('NEW_RUN');
  }
  const sent = github.requests.slice(before);
  expect(sent.filter(({ url }) => url.includes('head='))).toEqual([]);
  expect(sent.filter(({ body }) => String(body?.query).includes('IssuePullRequestMap'))).toHaveLength(1);

  pullRequests.stop();
  await events.stop();
});
