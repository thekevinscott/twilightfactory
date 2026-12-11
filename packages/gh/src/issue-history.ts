import type { Octokit } from '@octokit/rest';
import { type Entry, labelsOf } from './issue-changes.js';

const PER_PAGE = 100;

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

export interface HistoryIssue {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string[];
  author: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  // The epic it sits under.
  parent: number | null;
  // How many open issues block it.
  blockedBy: number;
  stateReason: string | null;
}

export interface HistoryComment {
  issue: number;
  id: number;
  body: string;
  author: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  bot: boolean;
}

const parentOf = (entry: Entry) => {
  const number = Number(/\/issues\/(?<number>\d+)$/.exec(entry.parent_issue_url ?? '')?.groups?.number);
  return Number.isInteger(number) ? number : null;
};

interface Listed {
  updated_at: string;
}

// Each page starts at the last one's newest `updated_at`, so an item updated mid-read moves to the end of the list
// without shifting an unread one onto a page already read. A page all at one timestamp goes on by page number.
const sinceList = async function* sinceList<T extends Listed>(read: (since: string | undefined, page: number) => Promise<T[]>, from: string | undefined) {
  let since = from;
  let page = 1;
  let batch: T[];
  do {
    batch = await read(since, page);
    yield batch;
    const newest = batch.at(-1)?.updated_at;
    if (newest !== undefined && newest !== since) {
      since = newest;
      page = 1;
    } else {
      page += 1;
    }
  } while (batch.length === PER_PAGE);
};

// Every issue updated at or after `since`, all of them without it, oldest update first, a page at a time. Pull
// requests are left out.
export const issueHistory = async function* issueHistory(github: Octokit, repo: string, since?: string): AsyncGenerator<HistoryIssue[]> {
  const read = async (from: string | undefined, page: number) =>
    (
      await github.rest.issues.listForRepo({
        ...split(repo),
        state: 'all',
        sort: 'updated',
        direction: 'asc',
        per_page: PER_PAGE,
        page,
        ...(from === undefined ? {} : { since: from }),
      })
    ).data as unknown as Entry[];
  for await (const batch of sinceList(read, since)) {
    yield batch
      .filter(entry => !entry.pull_request)
      .map(entry => ({
        number: entry.number,
        title: entry.title,
        body: entry.body ?? '',
        state: entry.state === 'closed' ? 'closed' : 'open',
        labels: labelsOf(entry),
        author: entry.user?.login ?? '',
        url: entry.html_url,
        createdAt: entry.created_at,
        updatedAt: entry.updated_at,
        closedAt: entry.closed_at,
        parent: parentOf(entry),
        blockedBy: entry.issue_dependencies_summary?.blocked_by ?? 0,
        stateReason: entry.state_reason ?? null,
      }));
  }
};

// Every comment on an issue in the repository updated at or after `since`, oldest update first, a page at a time.
// GitHub lists pull requests' comments here too; they are left out.
export const commentHistory = async function* commentHistory(github: Octokit, repo: string, since?: string): AsyncGenerator<HistoryComment[]> {
  const read = async (from: string | undefined, page: number) =>
    (
      await github.rest.issues.listCommentsForRepo({
        ...split(repo),
        sort: 'updated',
        direction: 'asc',
        per_page: PER_PAGE,
        page,
        ...(from === undefined ? {} : { since: from }),
      })
    ).data;
  for await (const batch of sinceList(read, since)) {
    yield batch.flatMap(comment => {
      const issue = Number(/\/issues\/(?<number>\d+)$/.exec(comment.issue_url)?.groups?.number);
      if (!Number.isInteger(issue) || comment.html_url.includes('/pull/')) {
        return [];
      }
      return [
        {
          issue,
          id: comment.id,
          body: comment.body ?? '',
          author: comment.user?.login ?? '',
          url: comment.html_url,
          createdAt: comment.created_at,
          updatedAt: comment.updated_at,
          bot: comment.user?.type === 'Bot',
        },
      ];
    });
  }
};
