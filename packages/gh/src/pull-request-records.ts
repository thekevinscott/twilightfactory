import type { Octokit } from '@octokit/rest';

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
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  mergeCommit: string | null;
  fixes: number[];
  comments: PullRequestRecordComment[];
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
  number title body url author { login } headRefName baseRefName headRefOid state createdAt updatedAt mergedAt
  mergeCommit { oid }
  closingIssuesReferences(first: 20) { nodes { number } }
  comments(first: 100) { nodes { databaseId author { login } body url createdAt } }
  reviewThreads(first: 30) { nodes { comments(first: 30) { nodes { databaseId author { login } body url createdAt path } } } }`;

const recordsQuery = `
query PullRequestRecords($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 50, after: $cursor, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${fields} }
    }
  }
}`;

const recordQuery = `
query PullRequestRecord($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { ${fields} }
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

const toRecord = (node: RecordNode): PullRequestRecord => ({
  number: node.number,
  title: node.title,
  body: node.body,
  url: node.url,
  author: node.author?.login ?? '',
  head: node.headRefName,
  base: node.baseRefName,
  headSha: node.headRefOid,
  state: node.state.toLowerCase() as PullRequestRecord['state'],
  createdAt: node.createdAt,
  updatedAt: node.updatedAt,
  mergedAt: node.mergedAt,
  mergeCommit: node.mergeCommit?.oid ?? null,
  fixes: node.closingIssuesReferences.nodes.map(issue => issue.number),
  comments: [
    ...node.comments.nodes.flatMap(each => comment('comment', each)),
    ...node.reviewThreads.nodes.flatMap(thread => thread.comments.nodes.flatMap(each => comment('review', each))),
  ],
});

// Every pull request numbered above `after`, newest first, a page of 50 per request. With `after` 0 it reads them all.
export const pullRequestRecords = async (github: Octokit, repo: string, after: number, cursor: string | null = null): Promise<PullRequestRecord[]> => {
  const page = await github
    .graphql<{ repository?: { pullRequests?: RecordsPage } }>(recordsQuery, { ...split(repo), cursor })
    .then(({ repository }) => repository?.pullRequests);
  if (page === undefined) {
    return [];
  }
  const { pageInfo, nodes } = page;
  const newer = nodes.filter(node => node.number > after).map(toRecord);
  if (newer.length < nodes.length || !pageInfo.hasNextPage || pageInfo.endCursor === null) {
    return newer;
  }
  return [...newer, ...(await pullRequestRecords(github, repo, after, pageInfo.endCursor))];
};

export const pullRequestRecord = async (github: Octokit, repo: string, number: number): Promise<PullRequestRecord | undefined> => {
  const { repository } = await github.graphql<{ repository?: { pullRequest?: RecordNode | null } }>(recordQuery, { ...split(repo), number });
  return repository?.pullRequest ? toRecord(repository.pullRequest) : undefined;
};
