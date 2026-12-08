import { createHash } from "node:crypto";
import type { Found, PollContext } from "./events.js";
import { defineWatcher } from "./events.js";
import { SUB_ISSUE_TYPES, subIssuesField, subIssueTracker, subIssueWebhook } from "./sub-issues.js";

export interface Issue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string[];
  author: string;
  url: string;
  // How many open issues GitHub has blocking it.
  blockedBy: number;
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
  // A GitHub App or other bot account wrote it.
  bot?: boolean;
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
  sub_issues_summary?: { total: number; completed: number };
  issue_dependencies_summary?: { blocked_by: number };
}

interface Seen {
  state: string;
  edit: string;
  labels: string[];
  comments: number;
  updated: string;
  created: string;
  blocked: number;
  issue: boolean;
}

const PER_PAGE = 100;
// GitHub stamps whole seconds, lists some updates late, and this machine's clock drifts; dedupe absorbs the overlap.
const SKEW = 60_000;
// GraphQL's limit on `last`.
const MOST_COMMENTS = 100;
// How long after its filing an issue may still gain a blocked-by link that the list since the cursor won't show.
const NEW_ISSUE = 15 * 60_000;

const labelsOf = (entry: Entry) => entry.labels.map(label => (typeof label === "string" ? label : (label.name ?? ""))).toSorted();

const toIssue = (entry: Entry): Issue => ({
  number: entry.number,
  title: entry.title,
  body: entry.body ?? "",
  state: entry.state === "closed" ? "closed" : "open",
  labels: labelsOf(entry),
  author: entry.user?.login ?? "",
  url: entry.html_url,
  blockedBy: entry.issue_dependencies_summary?.blocked_by ?? 0,
});

// An edit leaves no timestamp of its own, so the key is the edited content. A new blocked-by link counts as one (#1463).
const editOf = (entry: Entry) =>
  createHash("sha1").update(JSON.stringify([entry.title, entry.body ?? "", entry.issue_dependencies_summary?.blocked_by ?? 0])).digest("hex").slice(0, 12);

const seenOf = (entry: Entry): Seen => ({
  state: entry.state,
  edit: editOf(entry),
  labels: labelsOf(entry),
  comments: entry.comments,
  updated: entry.updated_at,
  created: entry.created_at,
  blocked: entry.issue_dependencies_summary?.blocked_by ?? 0,
  issue: entry.pull_request === undefined,
});

// Keys a webhook and a poll agree on, so one change fires once whichever sees it first.
const opened = (entry: Entry): Found<Issue> => ({ type: "issues.opened", key: `${entry.number}`, data: toIssue(entry) });
const closed = (entry: Entry): Found<Issue> => ({ type: "issues.closed", key: `${entry.number}:${entry.closed_at}`, data: toIssue(entry) });
const reopened = (entry: Entry): Found<Issue> => ({ type: "issues.reopened", key: `${entry.number}:${entry.updated_at}`, data: toIssue(entry) });
const edited = (entry: Entry): Found<Issue> => ({ type: "issues.edited", key: `${entry.number}:${editOf(entry)}`, data: toIssue(entry) });
const BY_ACTION = { opened, edited, closed, reopened };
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

const closes = (entry: Entry, before: Seen | undefined) => !entry.pull_request && before?.state === "open" && entry.state === "closed";

interface CommentNode {
  databaseId: number;
  body: string;
  url: string;
  createdAt: string;
  author: { kind?: string; login: string } | null;
}

// The newest `count` comments of each issue or pull request, and the sub-issues of each issue `asked`, in one query.
const readChanged = async ({ github, repo }: PollContext, counts: Map<number, number>, asked: number[]) => {
  const [owner = "", name = ""] = repo.split("/");
  const nodes = "nodes { databaseId body url createdAt author { kind: __typename login } }";
  const fields = [...counts].map(([number, count]) => {
    const last = `comments(last: ${Math.min(count, MOST_COMMENTS)}) { ${nodes} }`;
    return `i${number}: issueOrPullRequest(number: ${number}) { ... on Issue { ${last} } ... on PullRequest { ${last} } }`;
  });
  const result = await github.graphql<{ repository: Record<string, unknown> }>(
    `query Changed($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${[...fields, ...asked.map(subIssuesField)].join(" ")} } }`,
    { owner, repo: name },
  );
  return result.repository;
};

const newComments = (repository: Record<string, unknown>, counts: Map<number, number>): Found<IssueComment>[] =>
  [...counts.keys()].flatMap(number =>
    ((repository[`i${number}`] as { comments: { nodes: CommentNode[] } } | null | undefined)?.comments.nodes ?? []).map(node => ({
      type: "issue_comment.created",
      key: `${node.databaseId}`,
      data: { issue: number, id: node.databaseId, body: node.body, author: node.author?.login ?? "", url: node.url, createdAt: node.createdAt, bot: node.author?.kind === "Bot" },
    })),
  );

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
// re-emits current state. Later polls read only what changed since a minute before the newest `updated_at` seen, so an
// idle repo answers the same URL with the same etag, a 304. Comments are fetched, in one GraphQL query, only for entries whose
// comment count rose. Sub-issues join that query for each changed issue; on the first poll, for each open epic.
export const issueWatcher = () => {
  const last = new Map<number, Seen>();
  const tracker = subIssueTracker();
  let cursor: string | null = null;
  let started = 0;

  // Undefined for one opened since the watch began. One that predates it and was never seen open is taken as it is
  // now, closed, with no new comments.
  const previous = (entry: Entry): Seen | undefined => {
    const known = last.get(entry.number);
    if (known !== undefined || Date.parse(entry.created_at) >= started - SKEW) { return known; }
    return { ...seenOf(entry), state: "closed" };
  };

  const listensSubIssues = (context: PollContext) => SUB_ISSUE_TYPES.some(type => context.listens(type));

  const commentsAndSubIssues = async (context: PollContext, counts: Map<number, number>, changed: number[]) => {
    const asked = listensSubIssues(context) ? tracker.asks(changed) : [];
    const commented = context.listens("issue_comment.created") ? counts : new Map<number, number>();
    if (asked.length === 0 && commented.size === 0) { return []; }
    const repository = await readChanged(context, commented, asked);
    return [...newComments(repository, commented), ...tracker.read(repository, asked)];
  };

  // One deleted since it was seen (404, 410) is forgotten (#1616).
  const orGone = (error: unknown) => { if ([404, 410].includes((error as { status?: number }).status ?? 0)) { return null; } throw error; };
  const reread = async (context: PollContext, numbers: number[], next: Map<number, Seen | null>): Promise<Found[]> => {
    const found: Found[] = [];
    for (const number of numbers) {
      const entry = await context.get<Entry>("GET /repos/{owner}/{repo}/issues/{issue_number}", { issue_number: number }).catch(orGone);
      if (entry === null) { next.set(number, null); continue; }
      found.push(...issueChanges(entry, last.get(number)));
      next.set(number, seenOf(entry));
    }
    return found;
  };

  const openUnlisted = (listed: Set<number>, which: (seen: Seen) => boolean) =>
    [...last].filter(([number, seen]) => seen.issue && !listed.has(number) && seen.state === "open" && which(seen)).map(([number]) => number);

  // GitHub leaves a blocked issue's updated_at alone when its blocker closes, so the list since the cursor misses it.
  // A close re-reads each open issue last seen blocked (#1581).
  const unblocked = (context: PollContext, listed: Set<number>, next: Map<number, Seen | null>) =>
    reread(context, openUnlisted(listed, seen => seen.blocked > 0), next);

  // Nor does a new blocked-by link touch it, so each poll re-reads the open issues filed lately and seen unblocked (#1741).
  // An unchanged one answers 304.
  const newlyBlocked = (context: PollContext, listed: Set<number>, next: Map<number, Seen | null>) =>
    reread(context, openUnlisted(listed, seen => seen.blocked === 0 && Date.now() - Date.parse(seen.created) < NEW_ISSUE), next);

  const first = async (context: PollContext): Promise<Found[]> => {
    last.clear();
    tracker.clear();
    started = Date.now();
    const open = await pages(context, { state: "open", sort: "updated", direction: "desc" });
    for (const entry of open) { last.set(entry.number, seenOf(entry)); }
    cursor = open.map(({ updated_at }) => updated_at).toSorted().at(-1) ?? new Date(started - SKEW).toISOString();
    const issues = open.filter(entry => !entry.pull_request);
    const epics = issues.filter(entry => (entry.sub_issues_summary?.total ?? 0) > 0).map(({ number }) => number);
    return [...(context.listens("issues.opened") ? issues.map(opened) : []), ...(await commentsAndSubIssues(context, new Map(), epics))];
  };

  const keep = (next: Map<number, Seen | null>, entries: Entry[]) => {
    for (const [number, seen] of next) { if (seen === null) { last.delete(number); } else { last.set(number, seen); } }
    cursor = [cursor ?? "", ...entries.map(({ updated_at }) => updated_at)].toSorted().at(-1) ?? cursor;
  };

  // What a poll saw is kept only once it returns, so a read that throws retries the whole window (#1616).
  const poll = async (context: PollContext): Promise<Found[]> => {
    if (context.since === null || cursor === null) { return first(context); }
    // GitHub can list an update after a later one, as a PR's merge before the close it causes (#1695), so each poll
    // reads back SKEW before the cursor; `last` drops what was seen.
    const since = new Date(Date.parse(cursor) - SKEW).toISOString();
    const entries = await pages(context, { state: "all", sort: "updated", direction: "asc", since });
    const found: Found[] = [];
    const counts = new Map<number, number>();
    const next = new Map<number, Seen | null>();
    const changed = entries.filter(entry => !entry.pull_request && last.get(entry.number)?.updated !== entry.updated_at).map(({ number }) => number);
    let closing = false;
    for (const entry of entries) {
      const before = previous(entry);
      closing ||= closes(entry, before);
      next.set(entry.number, seenOf(entry));
      const rose = entry.comments - (before?.comments ?? 0);
      if (rose > 0) { counts.set(entry.number, rose); }
      if (!entry.pull_request) { found.push(...issueChanges(entry, before)); }
    }
    const listed = new Set(entries.map(({ number }) => number));
    if (closing) { found.push(...(await unblocked(context, listed, next))); }
    found.push(...(await newlyBlocked(context, listed, next)));
    const all = [...found, ...(await commentsAndSubIssues(context, counts, changed))];
    keep(next, entries);
    return all;
  };

  return defineWatcher({
    types: ["issues.opened", "issues.edited", "issues.closed", "issues.reopened", "issues.labeled", "issues.unlabeled", "issue_comment.created", ...SUB_ISSUE_TYPES],
    webhook: {
      event: [
        "issues.opened",
        "issues.edited",
        "issues.closed",
        "issues.reopened",
        "issues.labeled",
        "issues.unlabeled",
        "issue_comment.created",
        "sub_issues.sub_issue_added",
        "sub_issues.sub_issue_removed",
      ],
      changes: webhook => {
        if (webhook.name === "sub_issues") { return subIssueWebhook(webhook.payload); }
        if (webhook.name === "issue_comment") {
          const { issue, comment } = webhook.payload;
          return [{
            type: "issue_comment.created",
            key: `${comment.id}`,
            data: { issue: issue.number, id: comment.id, body: comment.body, author: comment.user?.login ?? "", url: comment.html_url, createdAt: comment.created_at, bot: comment.user?.type === "Bot" },
          }];
        }
        const { payload } = webhook;
        const entry = payload.issue as Entry;
        if (payload.action === "labeled" || payload.action === "unlabeled") { return [labeling(`issues.${payload.action}`, entry, payload.label?.name ?? "")]; }
        return [BY_ACTION[payload.action](entry)];
      },
    },
    poll,
  });
};
