import { createHash } from "node:crypto";
import type { Found, PollContext } from "./events.js";
import { defineWatcher } from "./events.js";

export interface Issue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string[];
  author: string;
  url: string;
}

export interface LabeledIssue extends Issue {
  label: string;
}

// On an issue or a pull request: GitHub treats both as issues.
export interface IssueComment {
  issue: number;
  id: number;
  body: string;
  author: string;
  url: string;
  createdAt: string;
}

// The fields both a webhook payload and a list entry carry.
interface Entry {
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
}

interface Seen {
  state: string;
  edit: string;
  labels: string[];
  comments: number;
}

const PER_PAGE = 100;
// GitHub stamps whole seconds and this machine's clock drifts; dedupe absorbs the overlap.
const SKEW = 60_000;
// GraphQL's limit on `last`.
const MOST_COMMENTS = 100;

const labelsOf = (entry: Entry) => entry.labels.map(label => (typeof label === "string" ? label : (label.name ?? ""))).toSorted();

const toIssue = (entry: Entry): Issue => ({
  number: entry.number,
  title: entry.title,
  body: entry.body ?? "",
  state: entry.state === "closed" ? "closed" : "open",
  labels: labelsOf(entry),
  author: entry.user?.login ?? "",
  url: entry.html_url,
});

// An edit leaves no timestamp of its own, so the key is the edited content.
const editOf = (entry: Entry) => createHash("sha1").update(JSON.stringify([entry.title, entry.body ?? ""])).digest("hex").slice(0, 12);

const seenOf = (entry: Entry): Seen => ({ state: entry.state, edit: editOf(entry), labels: labelsOf(entry), comments: entry.comments });

// Keys a webhook and a poll agree on, so one change fires once whichever sees it first.
const opened = (entry: Entry): Found<Issue> => ({ type: "issues.opened", key: `${entry.number}`, data: toIssue(entry) });
const closed = (entry: Entry): Found<Issue> => ({ type: "issues.closed", key: `${entry.number}:${entry.closed_at}`, data: toIssue(entry) });
const reopened = (entry: Entry): Found<Issue> => ({ type: "issues.reopened", key: `${entry.number}:${entry.updated_at}`, data: toIssue(entry) });
const edited = (entry: Entry): Found<Issue> => ({ type: "issues.edited", key: `${entry.number}:${editOf(entry)}`, data: toIssue(entry) });
const labeling = (type: "issues.labeled" | "issues.unlabeled", entry: Entry, label: string): Found<LabeledIssue> => ({
  type,
  key: `${entry.number}:${label}:${labelsOf(entry).join(",")}`,
  data: { ...toIssue(entry), label },
});

const issueChanges = (entry: Entry, before: Seen | undefined): Found[] => {
  if (before === undefined) { return [opened(entry), ...(entry.state === "closed" ? [closed(entry)] : [])]; }
  const now = seenOf(entry);
  const labels = new Set(now.labels);
  const earlier = new Set(before.labels);
  return [
    ...(before.state === now.state ? [] : [now.state === "closed" ? closed(entry) : reopened(entry)]),
    ...(before.edit === now.edit ? [] : [edited(entry)]),
    ...now.labels.filter(label => !earlier.has(label)).map(label => labeling("issues.labeled", entry, label)),
    ...before.labels.filter(label => !labels.has(label)).map(label => labeling("issues.unlabeled", entry, label)),
  ];
};

interface CommentNode {
  databaseId: number;
  body: string;
  url: string;
  createdAt: string;
  author: { login: string } | null;
}

// The newest `count` comments of each issue or pull request, in one query.
const newComments = async ({ github, repo }: PollContext, counts: Map<number, number>): Promise<Found<IssueComment>[]> => {
  if (counts.size === 0) { return []; }
  const [owner = "", name = ""] = repo.split("/");
  const nodes = "nodes { databaseId body url createdAt author { login } }";
  const fields = [...counts].map(([number, count]) => {
    const last = `comments(last: ${Math.min(count, MOST_COMMENTS)}) { ${nodes} }`;
    return `i${number}: issueOrPullRequest(number: ${number}) { ... on Issue { ${last} } ... on PullRequest { ${last} } }`;
  });
  const result = await github.graphql<{ repository: Record<string, { comments: { nodes: CommentNode[] } } | null> }>(
    `query NewComments($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields.join(" ")} } }`,
    { owner, repo: name },
  );
  return [...counts.keys()].flatMap(number =>
    (result.repository[`i${number}`]?.comments.nodes ?? []).map(node => ({
      type: "issue_comment.created",
      key: `${node.databaseId}`,
      data: { issue: number, id: node.databaseId, body: node.body, author: node.author?.login ?? "", url: node.url, createdAt: node.createdAt },
    })),
  );
};

const pages = async ({ get }: PollContext, params: Record<string, unknown>): Promise<Entry[]> => {
  const entries: Entry[] = [];
  for (let page = 1; ; page += 1) {
    const batch = await get<Entry[]>("GET /repos/{owner}/{repo}/issues", { ...params, per_page: PER_PAGE, page });
    entries.push(...batch);
    if (batch.length < PER_PAGE) { return entries; }
  }
};

// Issues and their comments from one read of the issue list per poll, which lists pull requests too.
// The first poll reads the open issues and fires each as opened: the last state lives in memory, so a restart
// re-emits current state. Later polls read only what changed since the newest `updated_at` seen, so an idle repo
// answers the same URL with the same etag, a 304. Comments are fetched, in one GraphQL query, only for entries whose
// comment count rose.
export const issueWatcher = () => {
  const last = new Map<number, Seen>();
  let cursor: string | null = null;
  let started = 0;

  // Undefined for one opened since the watch began. One that predates it and was never seen open is taken as it is
  // now, closed, with no new comments.
  const previous = (entry: Entry): Seen | undefined => {
    const known = last.get(entry.number);
    if (known !== undefined || Date.parse(entry.created_at) >= started - SKEW) { return known; }
    return { ...seenOf(entry), state: "closed" };
  };

  const first = async (context: PollContext): Promise<Found[]> => {
    last.clear();
    started = Date.now();
    const open = await pages(context, { state: "open", sort: "updated", direction: "desc" });
    for (const entry of open) { last.set(entry.number, seenOf(entry)); }
    cursor = open.map(({ updated_at }) => updated_at).toSorted().at(-1) ?? new Date(started - SKEW).toISOString();
    return context.listens("issues.opened") ? open.filter(entry => !entry.pull_request).map(opened) : [];
  };

  const poll = async (context: PollContext): Promise<Found[]> => {
    if (context.since === null || cursor === null) { return first(context); }
    const entries = await pages(context, { state: "all", sort: "updated", direction: "asc", since: cursor });
    const found: Found[] = [];
    const counts = new Map<number, number>();
    for (const entry of entries) {
      const before = previous(entry);
      last.set(entry.number, seenOf(entry));
      const rose = entry.comments - (before?.comments ?? 0);
      if (rose > 0) { counts.set(entry.number, rose); }
      if (!entry.pull_request) { found.push(...issueChanges(entry, before)); }
    }
    cursor = [cursor, ...entries.map(({ updated_at }) => updated_at)].toSorted().at(-1) ?? cursor;
    const comments = context.listens("issue_comment.created") ? await newComments(context, counts) : [];
    return [...found, ...comments];
  };

  return defineWatcher({
    types: ["issues.opened", "issues.edited", "issues.closed", "issues.reopened", "issues.labeled", "issues.unlabeled", "issue_comment.created"],
    webhook: {
      event: ["issues.opened", "issues.edited", "issues.closed", "issues.reopened", "issues.labeled", "issues.unlabeled", "issue_comment.created"],
      changes: webhook => {
        if (webhook.name === "issue_comment") {
          const { issue, comment } = webhook.payload;
          return [{
            type: "issue_comment.created",
            key: `${comment.id}`,
            data: { issue: issue.number, id: comment.id, body: comment.body, author: comment.user?.login ?? "", url: comment.html_url, createdAt: comment.created_at },
          }];
        }
        const { payload } = webhook;
        const entry = payload.issue as Entry;
        if (payload.action === "opened") { return [opened(entry)]; }
        if (payload.action === "edited") { return [edited(entry)]; }
        if (payload.action === "closed") { return [closed(entry)]; }
        if (payload.action === "reopened") { return [reopened(entry)]; }
        return [labeling(`issues.${payload.action}`, entry, payload.label?.name ?? "")];
      },
    },
    poll,
  });
};
