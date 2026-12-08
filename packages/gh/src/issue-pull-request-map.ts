import type { Octokit } from "@octokit/rest";
import type { IssuePullRequest } from "./fix-pull-requests.js";
import type { GH } from "./gh.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

interface Node {
  number: number;
  url: string;
  headRefName: string;
  headRefOid: string;
  merged: boolean;
  closed: boolean;
  isDraft: boolean;
  closingIssuesReferences: { nodes: { number: number }[] };
}

const fields = "number url headRefName headRefOid merged closed isDraft closingIssuesReferences(first: 20) { nodes { number } }";

// Every open pull request, and the recently updated ones so a merge or close is in it too.
const query = `query IssuePullRequestMap($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    open: pullRequests(states: OPEN, first: 100) { nodes { ${fields} } }
    recent: pullRequests(first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${fields} } }
  }
}`;

interface Linked extends IssuePullRequest {
  closes: number[];
}

const linked = (node: Node): Linked => ({
  number: node.number,
  branch: node.headRefName,
  headSha: node.headRefOid,
  merged: node.merged,
  draft: node.isDraft,
  url: node.url,
  closed: node.closed,
  closes: node.closingIssuesReferences.nodes.map(({ number }) => number),
});

const read = async (github: Octokit, repo: string): Promise<Map<number, Linked>> => {
  const result = await github.graphql<{ repository: { open: { nodes: Node[] }; recent: { nodes: Node[] } } }>(query, split(repo));
  const pulls = new Map<number, Linked>();
  for (const node of [...result.repository.recent.nodes, ...result.repository.open.nodes]) { pulls.set(node.number, linked(node)); }
  return pulls;
};

// Opened, edited (a new `Fixes #N`) and closed change who closes what.
const CHANGES = ["pull_request.opened", "pull_request.edited", "pull_request.closed"] as const;

export interface IssuePullRequestMap {
  // Like `issuePullRequests`: newest first, and one closed unmerged only when `closed` asks for it.
  pullRequests: (issue: number, options?: { closed?: boolean }) => Promise<IssuePullRequest[]>;
  // The issues a pull request closes when it merges.
  closes: (pullRequest: number) => Promise<number[]>;
  // Every pull request from the branch, open or closed, newest first (#1468).
  branch: (name: string) => Promise<IssuePullRequest[]>;
  // Reads again on the next ask, for a push or a pull request tf made itself, which no event may report yet.
  refresh: () => void;
  stop: () => void;
}

// Which pull requests close which issues, from one query that reruns only after a pull request event (#1389).
// <FLAG:3> No event fires on a push or on going ready, so a head sha or draft flag can lag until the next one.
export const issuePullRequestMap = (events: GH, github: Octokit, repo: string): IssuePullRequestMap => {
  let version = 0;
  let last: { version: number; pulls: Promise<Map<number, Linked>> } | undefined;
  const stale = () => { version += 1; };
  // Subscribed on the first ask, so a map nobody reads polls nothing.
  let stops: (() => void)[] | undefined;
  const pulls = () => {
    stops ??= CHANGES.map(type => events.on(type, stale));
    if (last?.version !== version) {
      const pending = read(github, repo);
      const entry = { version, pulls: pending };
      last = entry;
      // A failed read is not kept, so the next ask tries again.
      pending.catch(() => {
        if (last === entry) { last = undefined; }
      });
    }
    return last.pulls;
  };
  return {
    pullRequests: async (issue, { closed = false } = {}) =>
      [...(await pulls()).values()]
        .filter(pr => pr.closes.includes(issue) && (closed || pr.merged || !pr.closed))
        .map(({ closes: _, ...pr }) => pr)
        .toSorted((a, b) => b.number - a.number),
    closes: async pullRequest => (await pulls()).get(pullRequest)?.closes ?? [],
    branch: async name =>
      [...(await pulls()).values()]
        .filter(pr => pr.branch === name)
        .map(({ closes: _, ...pr }) => pr)
        .toSorted((a, b) => b.number - a.number),
    refresh: stale,
    stop: () => {
      const subscribed = stops ?? [];
      stops = undefined;
      for (const stop of subscribed) { stop(); }
    },
  };
};
