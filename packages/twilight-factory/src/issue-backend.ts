import * as gh from 'twilight-gh';
import { database } from './dirsql.js';
import { drillIssue, type SignedIn } from './state.js';

export type IssueState = 'open' | 'closed';

export interface ListedIssue {
  number: number;
  title: string;
  state: IssueState;
  author: string;
  labels: string[];
  url: string;
}

export interface IssueQuery {
  state?: IssueState | 'all';
  search?: string;
}

export interface NewIssue {
  title: string;
  body: string;
  labels: string[];
}

// What `tf issue` asks of an issue tracker. Nothing here names GitHub, so another tracker can answer it (#2662).
export interface IssueBackend {
  show: (number: number) => Promise<object>;
  list: (query: IssueQuery) => Promise<ListedIssue[]>;
  create: (issue: NewIssue) => Promise<{ number: number; url: string }>;
}

const labelsOf = (json: unknown): string[] => {
  try {
    const labels = JSON.parse(String(json));
    return Array.isArray(labels) ? labels.map(String) : [];
  } catch {
    return [];
  }
};

// From tf's local copy of the issues, which gh keeps current; tf reads none from GitHub (#3273).
const storedIssues = async (cwd: string, { state = 'open', search }: IssueQuery): Promise<ListedIssue[]> => {
  const db = database(cwd);
  await db.ready;
  const text = search?.toLowerCase();
  const rows = await db.query(
    `SELECT number, title, body, state, labels, author, url FROM issues${state === 'all' ? '' : ' WHERE state = ?'} ORDER BY number DESC`,
    state === 'all' ? [] : [state],
  );
  return rows
    .filter(row => !text || `${row.title ?? ''}\n${row.body ?? ''}`.toLowerCase().includes(text))
    .map(row => ({
      number: Number(row.number),
      title: String(row.title ?? ''),
      state: row.state === 'closed' ? 'closed' : 'open',
      author: String(row.author ?? ''),
      labels: labelsOf(row.labels),
      url: String(row.url ?? ''),
    }));
};

const githubIssues = (connection: SignedIn, cwd: string): IssueBackend => ({
  show: number => drillIssue(connection, number, cwd),
  list: query => storedIssues(cwd, query),
  create: async issue => {
    const { number, url } = await gh.createIssue(connection.github, connection.repo, issue);
    return { number, url };
  },
});

// GitHub is the only tracker today; a GitLab one would be picked here.
export const issueBackend = (connection: SignedIn, cwd: string): IssueBackend => githubIssues(connection, cwd);
