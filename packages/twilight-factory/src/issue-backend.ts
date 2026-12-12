import * as gh from 'twilight-gh';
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

const labelNames = (labels: gh.ListedIssue['labels']) => labels.map(label => (typeof label === 'string' ? label : (label.name ?? ''))).filter(Boolean);

// GitHub's issue list holds pull requests too, and only its newest 100 are searched.
const githubIssues = (connection: SignedIn, cwd: string): IssueBackend => ({
  show: number => drillIssue(connection, number, cwd),
  list: async ({ state = 'open', search }) => {
    const text = search?.toLowerCase();
    return (await gh.issueList(connection.github, connection.repo, state))
      .filter(issue => !issue.pull_request && (state === 'all' || issue.state === state))
      .filter(issue => !text || `${issue.title}\n${issue.body ?? ''}`.toLowerCase().includes(text))
      .map(issue => ({
        number: issue.number,
        title: issue.title,
        state: issue.state === 'closed' ? 'closed' : 'open',
        author: issue.user?.login ?? '',
        labels: labelNames(issue.labels),
        url: issue.html_url,
      }));
  },
  create: async issue => {
    const { number, url } = await gh.createIssue(connection.github, connection.repo, issue);
    return { number, url };
  },
});

// GitHub is the only tracker today; a GitLab one would be picked here.
export const issueBackend = (connection: SignedIn, cwd: string): IssueBackend => githubIssues(connection, cwd);
