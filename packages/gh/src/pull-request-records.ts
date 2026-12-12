import { createHash } from 'node:crypto';
import type { Octokit } from '@octokit/rest';
import { isRateLimit } from './client.js';
import { defineWatcher, type Found, type PollContext } from './events.js';

export interface PullRequestRecordComment {
  id: number;
  kind: 'comment' | 'review';
  author: string;
  body: string;
  url: string;
  createdAt: string;
  // The file a review comment is on.
  path?: string;
}

// One file a pull request changes. GitHub leaves out a binary or very large file's patch.
export interface PullRequestRecordFile {
  path: string;
  additions: number;
  deletions: number;
  patch: string | null;
}

// One pull request as tf keeps it on disk for dirsql (#2694).
export interface PullRequestRecord {
  number: number;
  // GraphQL's id, which marking a draft ready and turning on auto-merge take.
  nodeId: string;
  title: string;
  body: string;
  url: string;
  author: string;
  head: string;
  base: string;
  headSha: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  autoMerge: boolean;
  labels: string[];
  // As GitHub last computed it when the record was read; main moving on doesn't update a pull request (#3390).
  mergeable: 'mergeable' | 'conflicting' | 'unknown';
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  mergeCommit: string | null;
  fixes: number[];
  comments: PullRequestRecordComment[];
  // Only an open pull request's, so the issue view's Diff tab needs no read of its own (#3402); empty once it closes.
  files: PullRequestRecordFile[];
}

interface Author {
  login: string;
}

interface CommentNode {
  databaseId: number | null;
  author: Author | null;
  body: string;
  url: string;
  createdAt: string;
  path?: string;
}

interface RecordNode {
  id: string;
  number: number;
  title: string;
  body: string;
  url: string;
  author: Author | null;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft?: boolean;
  autoMergeRequest?: { enabledAt: string | null } | null;
  labels?: { nodes: { name: string }[] };
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  mergeCommit: { oid: string } | null;
  closingIssuesReferences: { nodes: { number: number }[] };
  comments: { nodes: CommentNode[] };
  reviewThreads: { nodes: { comments: { nodes: CommentNode[] } }[] };
}

interface RecordsPage {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: RecordNode[];
}

// Connections past these sizes are cut short: GitHub prices a query by them.
const fields = `
  id number title body url author { login } headRefName baseRefName headRefOid state isDraft mergeable createdAt updatedAt mergedAt
  mergeCommit { oid }
  autoMergeRequest { enabledAt }
  labels(first: 20) { nodes { name } }
  closingIssuesReferences(first: 20) { nodes { number } }
  comments(first: 100) { nodes { databaseId author { login } body url createdAt } }
  reviewThreads(first: 30) { nodes { comments(first: 30) { nodes { databaseId author { login } body url createdAt path } } } }`;

const recordsQuery = `
query PullRequestRecords($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 50, after: $cursor, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${fields} }
    }
  }
}`;

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, name };
};

const comment = (kind: PullRequestRecordComment['kind'], node: CommentNode): PullRequestRecordComment[] =>
  node.databaseId === null
    ? []
    : [
        {
          id: node.databaseId,
          kind,
          author: node.author?.login ?? '',
          body: node.body,
          url: node.url,
          createdAt: node.createdAt,
          ...(node.path === undefined ? {} : { path: node.path }),
        },
      ];

const toRecord = (node: RecordNode, files: PullRequestRecordFile[]): PullRequestRecord => ({
  number: node.number,
  nodeId: node.id,
  title: node.title,
  body: node.body,
  url: node.url,
  author: node.author?.login ?? '',
  head: node.headRefName,
  base: node.baseRefName,
  headSha: node.headRefOid,
  state: node.state.toLowerCase() as PullRequestRecord['state'],
  draft: node.isDraft === true,
  autoMerge: Boolean(node.autoMergeRequest),
  labels: node.labels?.nodes.map(label => label.name) ?? [],
  mergeable: (node.mergeable?.toLowerCase() ?? 'unknown') as PullRequestRecord['mergeable'],
  createdAt: node.createdAt,
  updatedAt: node.updatedAt,
  mergedAt: node.mergedAt,
  mergeCommit: node.mergeCommit?.oid ?? null,
  fixes: node.closingIssuesReferences.nodes.map(issue => issue.number),
  comments: [
    ...node.comments.nodes.flatMap(each => comment('comment', each)),
    ...node.reviewThreads.nodes.flatMap(thread => thread.comments.nodes.flatMap(each => comment('review', each))),
  ],
  files,
});

interface ListedFile {
  filename: string;
  additions: number;
  deletions: number;
  patch?: string;
}

// GraphQL has no patches, so each open pull request costs one REST read, ETag-cached. A failed read leaves its files
// empty rather than dropping every record in the poll.
const filesOf = async ({ get }: PollContext, node: RecordNode): Promise<PullRequestRecordFile[]> => {
  if (node.state !== 'OPEN') {
    return [];
  }
  try {
    const files = await get<ListedFile[]>('GET /repos/{owner}/{repo}/pulls/{pull_number}/files', { pull_number: node.number, per_page: 100 });
    return files.map(file => ({ path: file.filename, additions: file.additions, deletions: file.deletions, patch: file.patch ?? null }));
  } catch (error) {
    if (isRateLimit(error)) {
      throw error;
    }
    return [];
  }
};

// GitHub's clock and ours differ; a pull request updated this close to the last poll is read again.
const SKEW_MS = 5 * 60_000;

// Every pull request updated since `since`, newest first, a page of 50 per query. With no `since` it reads them all.
const updatedSince = async (github: Octokit, repo: string, since: Date | null, cursor: string | null = null): Promise<RecordNode[]> => {
  const page = await github
    .graphql<{ repository?: { pullRequests?: RecordsPage } }>(recordsQuery, { ...split(repo), cursor })
    .then(({ repository }) => repository?.pullRequests);
  if (page === undefined) {
    return [];
  }
  const { pageInfo, nodes } = page;
  const newer = since === null ? nodes : nodes.filter(node => Date.parse(node.updatedAt) >= since.getTime() - SKEW_MS);
  if (newer.length < nodes.length || !pageInfo.hasNextPage || pageInfo.endCursor === null) {
    return newer;
  }
  return [...newer, ...(await updatedSince(github, repo, since, pageInfo.endCursor))];
};

// The same URL as openPullsEndpoint, so this read shares one ETag with the hub's poll and an unchanged list is a free
// 304. Undefined when it can't be read, so the records are read anyway.
const openList = async ({ get }: PollContext): Promise<string | undefined> => {
  try {
    const open = await get<unknown[]>('GET /repos/{owner}/{repo}/pulls', { state: 'open', per_page: 100 });
    return createHash('sha1').update(JSON.stringify(open)).digest('hex');
  } catch (error) {
    if (isRateLimit(error)) {
      throw error;
    }
    return undefined;
  }
};

// Changes the open list doesn't show, such as a comment on a closed pull request, wait for this.
const FULL_MS = 5 * 60_000;

// Poll only. The pull-request and train machines read the open ones, and the pull request tick learns which closed
// (#3388), so each poll reads the open list, and reads the records the moment it changes; a GraphQL page costs rate
// limit, so an unchanged list reads them only every FULL_MS (#3403). A failed read waits the same, so it isn't retried
// at the poll's pace. The first poll reads every pull request unless `GHOptions.since` says where a caller left off.
export const pullRequestRecordWatcher = () => {
  let fresh = true;
  let list: string | undefined;
  let from: Date | null = null;
  let triedAt: number | null = null;
  return defineWatcher({
    types: ['pull_request_record.changed'],
    poll: async (context): Promise<Found<PullRequestRecord>[]> => {
      // Null after the first poll only when GH dropped the watch, so it starts over.
      if (fresh || context.since === null) {
        fresh = false;
        list = undefined;
        from = context.since;
        triedAt = null;
      }
      const open = await openList(context);
      if (triedAt !== null && Date.now() - triedAt < FULL_MS && (open === undefined || open === list)) {
        return [];
      }
      const started = new Date();
      list = open;
      triedAt = started.getTime();
      let found: Found<PullRequestRecord>[];
      try {
        const nodes = await updatedSince(context.github, context.repo, from);
        found = await Promise.all(
          nodes.toReversed().map(async node => ({
            type: 'pull_request_record.changed' as const,
            key: `${node.number}@${node.updatedAt}`,
            data: toRecord(node, await filesOf(context, node)),
          })),
        );
      } catch (error) {
        if (isRateLimit(error)) {
          throw error;
        }
        return [];
      }
      from = started;
      return found;
    },
  });
};
