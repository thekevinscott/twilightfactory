import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { AgentRequest, AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, fakeGitHub, git, repo, type Request } from '../implementors/fakes.ts';

// #1734: with `merge = "train"`, a pull request whose head conflicts with an older one in the train is left out of it,
// and its agent starts through the conflict path. GitHub sees no conflict: each merges cleanly into main alone.

const twoPullRequests = () => {
  const { cwd, origin } = checkout();
  writeFileSync(path.join(cwd, 'shared.txt'), 'one\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'Add shared.txt');
  git(cwd, 'push', '-q', 'origin', 'main');
  const branch = (name: string, line: string) => {
    git(cwd, 'checkout', '-q', '-b', name, 'main');
    writeFileSync(path.join(cwd, 'shared.txt'), `${line}\n`);
    git(cwd, 'commit', '-q', '-am', `Edit shared.txt on ${name}`);
    git(cwd, 'push', '-q', 'origin', name);
    const sha = git(cwd, 'rev-parse', 'HEAD');
    git(cwd, 'checkout', '-q', 'main');
    return sha;
  };
  return { cwd, origin, older: branch('b1', 'older'), newer: branch('b2', 'newer') };
};

const listed = (number: number, sha: string) => ({
  number,
  node_id: `PR_${number}`,
  head: { ref: `b${number}`, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/owner/name/pull/${number}`,
  draft: false,
  auto_merge: null,
  labels: [],
});

const github = (pulls: object[]) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls')) { return pulls; }
    if (pathname.endsWith('/comments')) { return []; }
    if (pathname.includes('/commits/')) { return { commit: { committer: { date: '2026-12-01T00:00:00Z' } }, check_runs: [] }; }
    return {};
  });

const mod = (started: AgentRequest[]): AgentRequests => ({
  start: request => {
    started.push(request);
    writeFileSync(request.stateFile, JSON.stringify({ ...JSON.parse(readFileSync(request.stateFile, 'utf8')), state: 'working' }));
  },
  stop: () => undefined,
});

const fail = (_number: number, error: unknown) => { throw error; };

test("With merge = \"train\", the train holds the older pull request and the newer one's agent starts with a conflict", async () => {
  const { cwd, older, newer } = twoPullRequests();
  const fake = github([listed(1, older), listed(2, newer)]);
  const started: AgentRequest[] = [];
  const tick = { github: fake.github, repo, cwd, requests: mod(started), merge: 'train' as const };
  expect(await tickPullRequests(tick, fail)).toEqual([[1, 'SET_TO_AUTOMERGE'], [2, 'AGENT']]);
  await tickPullRequests(tick, fail);
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 2]]);
});

test('Without merge = "train", neither pull request conflicts', async () => {
  const { cwd, older, newer } = twoPullRequests();
  const fake = github([listed(1, older), listed(2, newer)]);
  const started: AgentRequest[] = [];
  const tick = { github: fake.github, repo, cwd, requests: mod(started) };
  expect(await tickPullRequests(tick, fail)).toEqual([[1, 'SET_TO_AUTOMERGE'], [2, 'SET_TO_AUTOMERGE']]);
});
