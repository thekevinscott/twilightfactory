import { createHash } from 'node:crypto';
import type { Found } from './events.js';

export interface Issue {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string[];
  author: string;
  url: string;
  // How many open issues GitHub has blocking it.
  blockedBy: number;
  // Which open issues block it. A poll reads them; a webhook leaves them out unless none do (#2183).
  blockers?: number[];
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

export interface Seen {
  state: string;
  edit: string;
  labels: string[];
  comments: number;
  updated: string;
  blocked: number;
}

export const labelsOf = (entry: Entry) => entry.labels.map(label => (typeof label === 'string' ? label : (label.name ?? ''))).toSorted();

export const toIssue = (entry: Entry): Issue => ({
  number: entry.number,
  title: entry.title,
  body: entry.body ?? '',
  state: entry.state === 'closed' ? 'closed' : 'open',
  labels: labelsOf(entry),
  author: entry.user?.login ?? '',
  url: entry.html_url,
  blockedBy: entry.issue_dependencies_summary?.blocked_by ?? 0,
});

// An edit leaves no timestamp of its own, so the key is the edited content. A new blocked-by link counts as one (#1463).
export const editOf = (entry: Entry) =>
  createHash('sha1')
    .update(JSON.stringify([entry.title, entry.body ?? '', entry.issue_dependencies_summary?.blocked_by ?? 0]))
    .digest('hex')
    .slice(0, 12);

// The edit key with the blocker count GitHub had before, so a match means only the count moved.
const textOf = (entry: Entry, blocked: number) => editOf({ ...entry, issue_dependencies_summary: { blocked_by: blocked } });

export const seenOf = (entry: Entry): Seen => ({
  state: entry.state,
  edit: editOf(entry),
  labels: labelsOf(entry),
  comments: entry.comments,
  updated: entry.updated_at,
  blocked: entry.issue_dependencies_summary?.blocked_by ?? 0,
});

// Keys a webhook and a poll agree on, so one change fires once whichever sees it first.
export const opened = (entry: Entry): Found<Issue> => ({ type: 'issues.opened', key: `${entry.number}`, data: toIssue(entry) });
const closed = (entry: Entry): Found<Issue> => ({ type: 'issues.closed', key: `${entry.number}:${entry.closed_at}`, data: toIssue(entry) });
const reopened = (entry: Entry): Found<Issue> => ({ type: 'issues.reopened', key: `${entry.number}:${entry.updated_at}`, data: toIssue(entry) });
const edited = (entry: Entry): Found<Issue> => ({ type: 'issues.edited', key: `${entry.number}:${editOf(entry)}`, data: toIssue(entry) });
// No webhook carries a move in the blocker count, and a poll sees each move once, so its key holds when the poll saw
// it: blocked, unblocked and blocked again repeat their content, and the dedupe would drop the repeats (#2168).
const blockerMoved = (entry: Entry): Found<Issue> => ({ ...edited(entry), key: `${entry.number}:${editOf(entry)}:${Date.now()}` });
export const BY_ACTION = { opened, edited, closed, reopened };
export const labeling = (type: 'issues.labeled' | 'issues.unlabeled', entry: Entry, label: string): Found<LabeledIssue> => ({
  type,
  key: `${entry.number}:${label}:${labelsOf(entry).join(',')}`,
  data: { ...toIssue(entry), label },
});

export const issueChanges = (entry: Entry, before: Seen | undefined): Found[] => {
  if (before === undefined) {
    return [opened(entry), ...(entry.state === 'closed' ? [closed(entry)] : [])];
  }
  const now = seenOf(entry);
  const labels = new Set(now.labels);
  const earlier = new Set(before.labels);
  return [
    ...(before.state === now.state ? [] : [now.state === 'closed' ? closed(entry) : reopened(entry)]),
    ...(before.edit === now.edit ? [] : [textOf(entry, before.blocked) === before.edit ? blockerMoved(entry) : edited(entry)]),
    ...now.labels.filter(label => !earlier.has(label)).map(label => labeling('issues.labeled', entry, label)),
    ...before.labels.filter(label => !labels.has(label)).map(label => labeling('issues.unlabeled', entry, label)),
  ];
};
