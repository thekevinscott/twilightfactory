// The fields both a webhook payload and a list entry carry.
export interface Entry {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  labels: (string | { name?: string })[];
  user: { login: string } | null;
  html_url: string;
  comments: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  pull_request?: unknown;
  sub_issues_summary?: { total: number; completed: number };
  issue_dependencies_summary?: { blocked_by: number };
}

export interface BlockedNode {
  number: number;
  title: string;
  body: string;
  state: string;
  url: string;
  author: { login: string } | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  labels: { nodes: { name: string }[] };
  comments: { totalCount: number };
  issueDependenciesSummary: { blockedBy: number };
}

// GraphQL's limit on `first`.
const MOST_LABELS = 100;

// An issue as the issue list carries it, aliased so it joins the poll's one GraphQL query.
export const blockedField = (number: number) =>
  `b${number}: issue(number: ${number}) { number title body state url author { login } createdAt updatedAt closedAt labels(first: ${MOST_LABELS}) { nodes { name } } comments { totalCount } issueDependenciesSummary { blockedBy } }`;

export const entryOf = (node: BlockedNode): Entry => ({
  number: node.number,
  title: node.title,
  body: node.body,
  state: node.state === "CLOSED" ? "closed" : "open",
  labels: node.labels.nodes,
  user: node.author,
  html_url: node.url,
  comments: node.comments.totalCount,
  created_at: node.createdAt,
  updated_at: node.updatedAt,
  closed_at: node.closedAt,
  issue_dependencies_summary: { blocked_by: node.issueDependenciesSummary.blockedBy },
});
