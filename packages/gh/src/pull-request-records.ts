import type { Octokit } from '@octokit/rest';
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
  title: string;
  body: string;
  url: string;
  author: string;
  head: string;
  base: string;
  headSha: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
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
  number title body url author { login } headRefName baseRefName headRefOid state isDraft mergeable createdAt updatedAt mergedAt
  mergeCommit { oid }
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
  title: node.title,
  body: node.body,
  url: node.url,
  author: node.author?.login ?? '',
  head: node.headRefName,
  base: node.baseRefName,
  headSha: node.headRefOid,
  state: node.state.toLowerCase() as PullRequestRecord['state'],
  draft: node.isDraft === true,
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

// GraphQL has no patches, so each open pull request costs one REST read, ETag-cached.
const filesOf = async ({ get }: PollContext, node: RecordNode): Promise<PullRequestRecordFile[]> =>
  node.state === 'OPEN'
    ? (await get<ListedFile[]>('GET /repos/{owner}/{repo}/pulls/{pull_number}/files', { pull_number: node.number, per_page: 100 })).map(file => ({
        path: file.filename,
        additions: file.additions,
        deletions: file.deletions,
        patch: file.patch ?? null,
      }))
    : [];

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

// Poll only: a GraphQL page costs rate limit on every poll. A few minutes late only delays stopping a closed pull
// request's agent (#3388). The first poll reads every pull request unless `GHOptions.since` says where a caller left off.
export const pullRequestRecordWatcher = () =>
  defineWatcher({
    types: ['pull_request_record.changed'],
    interval: 5 * 60_000,
    poll: async (context): Promise<Found<PullRequestRecord>[]> =>
      Promise.all(
        (await updatedSince(context.github, context.repo, context.since)).toReversed().map(async node => ({
          type: 'pull_request_record.changed',
          key: `${node.number}@${node.updatedAt}`,
          data: toRecord(node, await filesOf(context, node)),
        })),
      ),
  });
