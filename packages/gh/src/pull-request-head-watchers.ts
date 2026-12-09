import type { Found, PollContext } from './events.js';
import { defineWatcher } from './events.js';
import { PER_PAGE, tip } from './pull-request-watchers.js';

export interface PullRequestHead {
  number: number;
  headSha: string;
  committedAt: string | undefined;
  base: string;
  baseSha: string;
  baseCommittedAt: string | undefined;
}

interface OpenItem {
  number: number;
  head: { sha: string };
  base: { ref: string; sha: string };
}

// The same URL as openPullsEndpoint, so these reads share one ETag with the hub's poll.
const openPulls = ({ get }: PollContext) => get<OpenItem[]>('GET /repos/{owner}/{repo}/pulls', { state: 'open', per_page: PER_PAGE });

interface Pushed {
  branch: string;
  sha: string;
}

// One read per distinct base; a pushed branch's tip comes from the push.
const baseTips = async (context: PollContext, open: OpenItem[], pushed?: Pushed) => {
  const tips = new Map<string, string | undefined>();
  if (pushed) {
    tips.set(pushed.branch, pushed.sha);
  }
  const refs = new Set(open.map(({ base }) => base.ref));
  for (const ref of refs) {
    if (!tips.has(ref)) {
      tips.set(ref, await tip(context, ref));
    }
  }
  return tips;
};

const forget = (dates: Map<string, unknown>, kept: Set<string>) => {
  for (const sha of dates.keys()) {
    if (!kept.has(sha)) {
      dates.delete(sha);
    }
  }
};

// Each open pull request's head and its base branch's tip, with the commits' dates. A commit never changes, so each sha
// is read once. The base is the branch's tip, not the pull request's base.sha, which can lag a push (#1467); a base
// whose tip can't be read falls back to base.sha.
export const pullRequestHeadWatcher = () => {
  const dates = new Map<string, string | undefined>();
  const dateOf = async ({ get }: PollContext, sha: string) => {
    if (!dates.has(sha)) {
      const { commit } = await get<{ commit: { committer: { date?: string } | null } }>('GET /repos/{owner}/{repo}/commits/{ref}', { ref: sha });
      dates.set(sha, commit.committer?.date);
    }
    return dates.get(sha);
  };
  const heads = async (context: PollContext, only?: number, pushed?: Pushed): Promise<Found<PullRequestHead>[]> => {
    const open = (await openPulls(context)).filter(({ number }) => only === undefined || number === only);
    const tips = await baseTips(context, open, pushed);
    const found: Found<PullRequestHead>[] = [];
    const kept = new Set<string>();
    for (const { number, head, base } of open) {
      const baseSha = tips.get(base.ref) ?? base.sha;
      kept.add(head.sha).add(baseSha);
      const committedAt = await dateOf(context, head.sha);
      const baseCommittedAt = await dateOf(context, baseSha);
      found.push({
        type: 'pull_request_head.pushed',
        key: `${number}:${head.sha}:${baseSha}`,
        data: { number, headSha: head.sha, committedAt, base: base.ref, baseSha, baseCommittedAt },
      });
    }
    if (only === undefined) {
      forget(dates, kept);
    }
    return found;
  };
  return defineWatcher({
    types: ['pull_request_head.pushed'],
    webhook: {
      event: ['push', 'pull_request.opened', 'pull_request.synchronize', 'pull_request.reopened', 'pull_request.edited'],
      changes: (webhook, context) => {
        if (webhook.name === 'push') {
          const { ref, after, repository } = webhook.payload;
          const branch = repository.default_branch;
          return ref === `refs/heads/${branch}` ? heads(context, undefined, { branch, sha: after }) : [];
        }
        return heads(context, webhook.payload.pull_request.number);
      },
    },
    poll: context => heads(context),
  });
};
