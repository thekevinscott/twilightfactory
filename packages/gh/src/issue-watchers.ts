import type { Found, PollContext } from './events.js';
import { defineWatcher } from './events.js';
import {
  BY_ACTION,
  blockedMove,
  type Entry,
  type Issue,
  type IssueComment,
  issueChanges,
  labeling,
  opened,
  type Seen,
  seenOf,
  withBlocked,
} from './issue-changes.js';
import { SUB_ISSUE_TYPES, subIssuesField, subIssueTracker, subIssueWebhook } from './sub-issues.js';

export type { Issue, IssueComment, LabeledIssue } from './issue-changes.js';

const PER_PAGE = 100;
// GitHub stamps whole seconds, lists some updates late, and this machine's clock drifts; dedupe absorbs the overlap.
const SKEW = 60_000;
// GraphQL's limit on `last` and `first`.
const MOST_COMMENTS = 100;
const MOST_BLOCKERS = 100;

interface CommentNode {
  databaseId: number;
  body: string;
  url: string;
  createdAt: string;
  author: { kind?: string; login: string } | null;
}

const blockersField = (number: number) => `b${number}: issue(number: ${number}) { blockedBy(first: ${MOST_BLOCKERS}) { nodes { number state } } }`;

// The newest `count` comments of each issue or pull request, the sub-issues of each issue `asked` and the blockers of
// each issue `blocked`, in one query.
const readChanged = async ({ github, repo }: PollContext, counts: Map<number, number>, asked: number[], blocked: number[]) => {
  const [owner = '', name = ''] = repo.split('/');
  const nodes = 'nodes { databaseId body url createdAt author { kind: __typename login } }';
  const fields = [...counts].map(([number, count]) => {
    const last = `comments(last: ${Math.min(count, MOST_COMMENTS)}) { ${nodes} }`;
    return `i${number}: issueOrPullRequest(number: ${number}) { ... on Issue { ${last} } ... on PullRequest { ${last} } }`;
  });
  const result = await github.graphql<{ repository: Record<string, unknown> }>(
    `query Changed($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${[...fields, ...asked.map(subIssuesField), ...blocked.map(blockersField)].join(' ')} } }`,
    { owner, repo: name },
  );
  return result.repository;
};

const newComments = (repository: Record<string, unknown>, counts: Map<number, number>): Found<IssueComment>[] =>
  [...counts.keys()].flatMap(number =>
    ((repository[`i${number}`] as { comments: { nodes: CommentNode[] } } | null | undefined)?.comments.nodes ?? []).map(node => ({
      type: 'issue_comment.created',
      key: `${node.databaseId}`,
      data: {
        issue: number,
        id: node.databaseId,
        body: node.body,
        author: node.author?.login ?? '',
        url: node.url,
        createdAt: node.createdAt,
        bot: node.author?.kind === 'Bot',
      },
    })),
  );

const issueData = (found: Found[]) => found.flatMap(({ type, data }) => (type.startsWith('issues.') ? [data as Issue] : []));

// Issues GitHub counts as blocked, whose blockers the poll's query reads.
const blockedOf = (found: Found[]) => [
  ...new Set(
    issueData(found)
      .filter(issue => issue.state === 'open' && issue.blockedBy > 0)
      .map(({ number }) => number),
  ),
];

const withBlockers = (found: Found[], repository: Record<string, unknown>) => {
  for (const issue of issueData(found)) {
    const read = repository[`b${issue.number}`] as { blockedBy: { nodes: { number: number; state: string }[] } } | null | undefined;
    if (issue.blockedBy === 0) {
      issue.blockers = [];
    } else if (read) {
      issue.blockers = read.blockedBy.nodes.filter(node => node.state === 'OPEN').map(node => node.number);
    }
  }
  return found;
};

const pages = async ({ get }: PollContext, params: Record<string, unknown>): Promise<Entry[]> => {
  const entries: Entry[] = [];
  for (let page = 1; ; page += 1) {
    const batch = await get<Entry[]>('GET /repos/{owner}/{repo}/issues', { ...params, per_page: PER_PAGE, page });
    entries.push(...batch);
    if (batch.length < PER_PAGE) {
      return entries;
    }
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
  // Kept across first polls, since the hub's dedupe outlives them.
  let blockedMoves = 0;

  // Undefined for one opened since the watch began. One that predates it and was never seen open is taken as it is
  // now, closed, with no new comments.
  const previous = (entry: Entry): Seen | undefined => {
    const known = last.get(entry.number);
    if (known !== undefined || Date.parse(entry.created_at) >= started - SKEW) {
      return known;
    }
    return { ...seenOf(entry), state: 'closed' };
  };

  const listensSubIssues = (context: PollContext) => SUB_ISSUE_TYPES.some(type => context.listens(type));

  // The issue changes `found`, with their blockers, and the comments and sub-issue changes they lead to.
  const withReads = async (context: PollContext, found: Found[], counts: Map<number, number>, changed: number[]) => {
    const asked = listensSubIssues(context) ? tracker.asks(changed) : [];
    const commented = context.listens('issue_comment.created') ? counts : new Map<number, number>();
    const blocked = blockedOf(found);
    if (asked.length === 0 && commented.size === 0 && blocked.length === 0) {
      return withBlockers(found, {});
    }
    const repository = await readChanged(context, commented, asked, blocked);
    return [...withBlockers(found, repository), ...newComments(repository, commented), ...tracker.read(repository, asked)];
  };

  const readOpen = (context: PollContext) => pages(context, { state: 'open', sort: 'updated', direction: 'desc' });

  // GitHub leaves an issue's updated_at alone when it gains a blocked-by link or its blocker closes, so the list since
  // the cursor misses both. Each poll reads the open list the first poll read, a 304 while nothing changed, and fires
  // where an issue's count of open blockers moved (#1581, #1741, #1747). That count stands over the list since the
  // cursor's, which can still show an issue unblocked after the open list showed its link (#2167).
  const blockedChanges = async (context: PollContext, next: Map<number, Seen>): Promise<Found[]> => {
    if (!context.listens('issues.edited')) {
      return [];
    }
    const open = await readOpen(context);
    const found: Found[] = [];
    for (const entry of open) {
      const before = next.get(entry.number) ?? last.get(entry.number);
      const { blocked } = seenOf(entry);
      if (entry.pull_request || before === undefined || blocked === before.blocked) {
        continue;
      }
      blockedMoves += 1;
      found.push(blockedMove(entry, blockedMoves));
      next.set(entry.number, { ...before, blocked });
    }
    return found;
  };

  // What the list since the cursor shows changed, and by how many comments. Its count of open blockers is the one last
  // seen: blockedChanges reads it from the open list.
  const listedChanges = (entries: Entry[], counts: Map<number, number>, next: Map<number, Seen>): Found[] =>
    entries.flatMap(entry => {
      const before = previous(entry);
      const read = before === undefined ? entry : withBlocked(entry, before.blocked);
      next.set(entry.number, seenOf(read));
      const rose = entry.comments - (before?.comments ?? 0);
      if (rose > 0) {
        counts.set(entry.number, rose);
      }
      return entry.pull_request ? [] : issueChanges(read, before);
    });

  const first = async (context: PollContext): Promise<Found[]> => {
    last.clear();
    tracker.clear();
    started = Date.now();
    const open = await readOpen(context);
    for (const entry of open) {
      last.set(entry.number, seenOf(entry));
    }
    cursor =
      open
        .map(({ updated_at }) => updated_at)
        .toSorted()
        .at(-1) ?? new Date(started - SKEW).toISOString();
    const issues = open.filter(entry => !entry.pull_request);
    const epics = issues.filter(entry => (entry.sub_issues_summary?.total ?? 0) > 0).map(({ number }) => number);
    return withReads(context, context.listens('issues.opened') ? issues.map(opened) : [], new Map(), epics);
  };

  // What a poll saw is kept only once it returns, so a read that throws retries the whole window (#1616).
  const poll = async (context: PollContext): Promise<Found[]> => {
    if (context.since === null || cursor === null) {
      return first(context);
    }
    // GitHub can list an update after a later one, as a PR's merge before the close it causes (#1695), so each poll
    // reads back SKEW before the cursor; `last` drops what was seen.
    const since = new Date(Date.parse(cursor) - SKEW).toISOString();
    const entries = await pages(context, { state: 'all', sort: 'updated', direction: 'asc', since });
    const counts = new Map<number, number>();
    const next = new Map<number, Seen>();
    const changed = entries.filter(entry => !entry.pull_request && last.get(entry.number)?.updated !== entry.updated_at).map(({ number }) => number);
    const found = [...listedChanges(entries, counts, next), ...(await blockedChanges(context, next))];
    const all = await withReads(context, found, counts, changed);
    for (const [number, seen] of next) {
      last.set(number, seen);
    }
    cursor = [cursor, ...entries.map(({ updated_at }) => updated_at)].toSorted().at(-1) ?? cursor;
    return all;
  };

  return defineWatcher({
    types: [
      'issues.opened',
      'issues.edited',
      'issues.closed',
      'issues.reopened',
      'issues.labeled',
      'issues.unlabeled',
      'issue_comment.created',
      ...SUB_ISSUE_TYPES,
    ],
    webhook: {
      event: [
        'issues.opened',
        'issues.edited',
        'issues.closed',
        'issues.reopened',
        'issues.labeled',
        'issues.unlabeled',
        'issue_comment.created',
        'sub_issues.sub_issue_added',
        'sub_issues.sub_issue_removed',
      ],
      changes: webhook => {
        if (webhook.name === 'sub_issues') {
          return subIssueWebhook(webhook.payload);
        }
        if (webhook.name === 'issue_comment') {
          const { issue, comment } = webhook.payload;
          return [
            {
              type: 'issue_comment.created',
              key: `${comment.id}`,
              data: {
                issue: issue.number,
                id: comment.id,
                body: comment.body,
                author: comment.user?.login ?? '',
                url: comment.html_url,
                createdAt: comment.created_at,
                bot: comment.user?.type === 'Bot',
              },
            },
          ];
        }
        const { payload } = webhook;
        const entry = payload.issue as Entry;
        if (payload.action === 'labeled' || payload.action === 'unlabeled') {
          return [labeling(`issues.${payload.action}`, entry, payload.label?.name ?? '')];
        }
        return [BY_ACTION[payload.action](entry)];
      },
    },
    poll,
  });
};
