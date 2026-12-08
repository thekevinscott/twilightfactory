import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AgentRequest, AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import type { OpenPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, fakeGitHub, git, type Request } from '../implementors/fakes.ts';

export const pr = (extra: Partial<OpenPullRequest> = {}): OpenPullRequest => ({
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: true,
  labels: [],
  ...extra,
});

export const comment = (body: string, createdAt: string) => ({ body, created_at: createdAt, createdAt });

interface World {
  mergeable?: string;
  comments?: { body: string; created_at: string }[];
  pushed?: string;
  based?: string;
  pulls?: object[];
  runs?: object[];
}

export const github = ({
  mergeable = 'clean',
  comments = [],
  pushed = '2026-12-01T00:00:00Z',
  based = '2026-12-01T00:00:00Z',
  pulls = [],
  runs = [],
}: World = {}) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls')) {
      return pulls;
    }
    if (pathname.endsWith('/reviews')) {
      return [];
    }
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
      return { total_count: runs.length, workflow_runs: runs };
    }
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: mergeable };
    }
    if (pathname.endsWith('/comments')) {
      return comments;
    }
    if (pathname.endsWith('/commits/main')) {
      return { commit: { committer: { date: based } } };
    }
    // The head's commit, and its check runs: "Main is green" failed on it after any run here finished (#1200).
    if (pathname.includes('/commits/')) {
      return {
        commit: { committer: { date: pushed } },
        check_runs: [{ name: 'Main is green', status: 'completed', conclusion: 'failure', completed_at: '2026-12-31T00:00:00Z' }],
      };
    }
    return {};
  });

export const paths = (requests: Request[]) => requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`);

export const withBranch = () => {
  const { cwd, origin } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:fix-thing');
  return { cwd, origin, dir: path.join(cwd, '.worktrees', 'fix-thing') };
};

export const readState = (dir: string) => JSON.parse(readFileSync(path.join(dir, '.state/pr/agent.json'), 'utf8'));

// As the Claude Code mod does: it starts the subagent and marks the state file working, with the change it has seen.
export const mod = (started: AgentRequest[] = []): AgentRequests => ({
  start: request => {
    started.push(request);
    const seen = request.seen === undefined ? {} : { seen: request.seen };
    writeFileSync(request.stateFile, JSON.stringify({ ...JSON.parse(readFileSync(request.stateFile, 'utf8')), state: 'working', ...seen }));
  },
  stop: () => undefined,
});
