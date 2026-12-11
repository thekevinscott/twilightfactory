import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DirSQL } from 'dirsql';
import * as gh from 'twilight-gh';
import { database, SETTINGS_DIR } from './dirsql.js';
import type { GitHub } from './implementors/action.js';
import type { BugIssue } from './throughput.js';

// A copy of GitHub's issues for dirsql to index (#2659). No machine reads it, so a lost or stale file changes nothing.
// The pane reads each epic's sub-issues from it (#3399).
const ISSUES_DIR = path.join(SETTINGS_DIR, 'issues');

const RETRY_MS = 10 * 60_000;

type StoredComment = gh.IssueComment & { updatedAt?: string };

interface IssueFile {
  number: number;
  title?: string;
  body?: string;
  state?: string;
  labels?: string[];
  author?: string;
  url?: string;
  createdAt?: string;
  // Set only by the history read, so the newest one is where the next read starts (#2693).
  updatedAt?: string;
  closedAt?: string | null;
  // The epic it sits under, null once taken out of it.
  parent?: number | null;
  blockedBy?: number;
  stateReason?: string | null;
  comments: StoredComment[];
}

export interface IssueHistory {
  github: GitHub;
  repo: string;
}

const newest = (dates: (string | undefined)[]) =>
  dates
    .filter(date => date !== undefined)
    .toSorted()
    .at(-1);

export const issueFiles = (events: Pick<gh.GH, 'on'>, cwd: string, onError: (error: unknown) => void, history?: IssueHistory) => {
  const dir = path.join(cwd, ISSUES_DIR);
  const fileOf = (number: number) => path.join(dir, `${number}.json`);
  const read = (number: number): IssueFile | undefined => {
    try {
      return JSON.parse(readFileSync(fileOf(number), 'utf8'));
    } catch {
      return undefined;
    }
  };
  // Renamed into place, so dirsql never reads half a file.
  const write = (file: IssueFile) => {
    try {
      mkdirSync(dir, { recursive: true });
      const temp = `${fileOf(file.number)}.${process.pid}`;
      writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`);
      renameSync(temp, fileOf(file.number));
    } catch (error) {
      onError(error);
    }
  };
  const putComment = (file: IssueFile, comment: StoredComment) =>
    write({ ...file, comments: [...file.comments.filter(({ id }) => id !== comment.id), comment].toSorted((a, b) => a.id - b.id) });

  // Where the history read picks up: the newest issue and comment it already wrote.
  const cursors = () => {
    const files = (() => {
      try {
        return readdirSync(dir).filter(name => /^\d+\.json$/.test(name));
      } catch {
        return [];
      }
    })().flatMap(name => {
      const file = read(Number.parseInt(name, 10));
      return file ? [file] : [];
    });
    return {
      issues: newest(files.map(({ updatedAt }) => updatedAt)),
      comments: newest(files.flatMap(({ comments }) => (Array.isArray(comments) ? comments.map(({ updatedAt }) => updatedAt) : []))),
    };
  };

  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  const each = async <T>(pages: AsyncGenerator<T[]>, put: (item: T) => void) => {
    for await (const page of pages) {
      if (stopped) {
        return;
      }
      for (const item of page) {
        put(item);
      }
    }
  };
  const sync = async ({ github, repo }: IssueHistory) => {
    const from = cursors();
    await each(gh.issueHistory(github, repo, from.issues), issue => {
      const file = read(issue.number);
      write({ ...file, ...issue, comments: file?.comments ?? [] });
    });
    await each(gh.commentHistory(github, repo, from.comments), comment => putComment(read(comment.issue) ?? { number: comment.issue, comments: [] }, comment));
  };
  // Read again from what is on disk after a failure. GitHub's own errors are quiet: the copy is only for SQL.
  const backfill = (from: IssueHistory) =>
    void sync(from).catch((error: unknown) => {
      if (stopped) {
        return;
      }
      if (typeof (error as { status?: unknown }).status !== 'number' && !gh.isRateLimit(error)) {
        onError(error);
      }
      const wait = gh.isRateLimit(error) ? Math.max(0, error.reset.getTime() - Date.now()) : RETRY_MS;
      retry = setTimeout(() => backfill(from), wait);
    });
  if (history) {
    backfill(history);
  }

  const stops = [
    events.on('issues', ({ data }) => {
      const { number, title, body, state, labels, author, url, blockedBy } = data;
      const file = read(number);
      write({ ...file, number, title, body, state, labels, author, url, blockedBy, stateReason: data.stateReason ?? null, comments: file?.comments ?? [] });
    }),
    events.on('sub_issues', ({ type, data: { parent, sub } }) => {
      const file = read(sub) ?? { number: sub, comments: [] };
      if (type !== 'sub_issues.sub_issue_removed') {
        write({ ...file, parent });
      } else if (file.parent === parent) {
        write({ ...file, parent: null });
      }
    }),
    // Pull requests' comments come too; only an issue already on file keeps them.
    events.on('issue_comment.created', ({ data }) => {
      const file = read(data.issue);
      if (!file || file.comments.some(({ id }) => id === data.id)) {
        return;
      }
      putComment(file, data);
    }),
  ];
  return () => {
    stopped = true;
    clearTimeout(retry);
    for (const stop of stops) {
      stop();
    }
  };
};

export interface StoredSubIssue {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  stateReason?: string;
}

// An epic's sub-issues, by the epic gh's sub-issue events last put each under (#3399).
export const storedSubIssues = async (cwd: string, epic: number): Promise<StoredSubIssue[]> => {
  const rows = await database(cwd).query('SELECT number, title, url, state, state_reason FROM issues WHERE parent = ? ORDER BY number', [epic]);
  return rows.map(row => {
    const sub: StoredSubIssue = {
      number: Number(row.number),
      title: String(row.title ?? ''),
      url: String(row.url ?? ''),
      state: row.state === 'closed' ? 'closed' : 'open',
    };
    if (typeof row.state_reason === 'string') {
      sub.stateReason = row.state_reason;
    }
    return sub;
  });
};

// One watch per checkout, never stopped: a stopped dirsql stream kept polling (#1227).
const subIssueWatches = new Map<DirSQL, Set<() => void>>();

// Each time a sub-issue's row changes, as the copy fills after a read of it.
export const onStoredSubIssues = (cwd: string, changed: () => void) => {
  const db = database(cwd);
  const known = subIssueWatches.get(db);
  const listeners = known ?? new Set<() => void>();
  if (!known) {
    subIssueWatches.set(db, listeners);
    void (async () => {
      for await (const { table, row, oldRow } of db.watch()) {
        if (table !== 'issues' || (row?.parent ?? oldRow?.parent ?? null) === null) {
          continue;
        }
        for (const listener of listeners) {
          listener();
        }
      }
    })().catch(() => {
      if (subIssueWatches.get(db) === listeners) {
        subIssueWatches.delete(db);
      }
    });
  }
  listeners.add(changed);
  return () => void listeners.delete(changed);
};

// When each issue in the copy opened, by number, for tf throughput's issue-to-merge times (#3210).
export const issueOpenings = async (cwd: string): Promise<Record<string, string>> => {
  const db = database(cwd);
  await db.ready;
  return Object.fromEntries(
    (await db.query('SELECT number, created_at FROM issues WHERE created_at IS NOT NULL')).map(row => [String(row.number), String(row.created_at)]),
  );
};

// The copy's issues labeled `bug` or `red`, for `tf throughput` (#3211). One with both counts as red.
export const bugIssues = async (cwd: string): Promise<BugIssue[]> => {
  const db = database(cwd);
  await db.ready;
  const labeled = (label: string) => `EXISTS (SELECT 1 FROM json_each(labels) WHERE value = '${label}')`;
  const rows = await db.query(`SELECT number, created_at, ${labeled('red')} AS red FROM issues WHERE ${labeled('bug')} OR ${labeled('red')}`);
  return rows.map(row => ({
    number: Number(row.number),
    kind: row.red ? 'red' : 'bug',
    createdAt: typeof row.created_at === 'string' ? row.created_at : null,
  }));
};
