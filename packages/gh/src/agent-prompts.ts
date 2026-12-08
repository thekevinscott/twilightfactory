// What an agent's task carries: tf's agents have no GitHub access (#805). The loop builds it for `tf prompt` from
// what its client holds, so these send only what it doesn't hold yet (#1403).
import type { Octokit } from '@octokit/rest';
import { issuePullRequests } from './fix-pull-requests.js';
import { recentRepoComments } from './issue-lists.js';
import { GATE, harnessRefusal, headRun, isRed, latestCheck, RED_LABEL, RUN_CI_LABEL, type Run, WORKFLOW } from './index.js';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

export interface ThreadComment {
  body: string;
  createdAt: string;
}

// A held answer for the thread can predate the comment that started the agent, which the loop saw in the repository's
// recent comments; those are held too, so the thread takes its comments from both (#1797).
const threadComments = async (github: Octokit, repo: string, number: number, { bots = true } = {}): Promise<ThreadComment[]> => {
  const [own, recent] = await Promise.all([
    github.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: 100 }).then(({ data }) => data),
    recentRepoComments(github, repo).then(
      comments => comments.filter(({ issue_url }) => issue_url?.endsWith(`/issues/${number}`)),
      () => [],
    ),
  ]);
  const held = new Set(own.map(({ id }) => id));
  return [...own, ...recent.filter(({ id }) => !held.has(id))]
    .filter(({ user }) => bots || user?.type !== 'Bot')
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map(({ body, created_at }) => ({ body: body ?? '', createdAt: created_at }));
};

// The comments people left on an issue or pull request, without bots'.
export const humanComments = (github: Octokit, repo: string, number: number) => threadComments(github, repo, number, { bots: false });

export interface IssueThread {
  title: string;
  body: string;
  comments: ThreadComment[];
  // Labeled red: the fixer's issue, with main's failures (#1630, #1643).
  red: boolean;
  // Its pull requests closed without merging, each with its comments (#1115).
  rejected: { url: string; comments: ThreadComment[] }[];
}

export const issueThread = async (github: Octokit, repo: string, issue: number): Promise<IssueThread> => {
  const [{ data }, comments] = await Promise.all([github.rest.issues.get({ ...split(repo), issue_number: issue }), threadComments(github, repo, issue)]);
  const closed = await issuePullRequests(github, repo, issue, { closed: true }).then(
    pulls => pulls.filter(pr => pr.closed && !pr.merged),
    () => [],
  );
  const rejected = await Promise.all(closed.map(async pr => ({ url: pr.url, comments: await threadComments(github, repo, pr.number) })));
  const red = (data.labels ?? []).some(label => (typeof label === 'string' ? label : label.name) === RED_LABEL);
  return { title: data.title, body: data.body ?? '', comments, red, rejected };
};

export interface PullRequestThread {
  number: number;
  url: string;
  head: string;
  base: string;
  comments: ThreadComment[];
  // Labeled run-ci: the fixer's pull request (#1630).
  runCi: boolean;
  // A run-ci pull request is judged by its own tests run (#893): its run at the head, when that failed or timed out.
  failedRun?: Run;
  // What that run failed beyond main's last run, as the gate listed it (#1664).
  beyondMain?: string[];
  // A run-ci pull request "Main is green" refused for changing the test harness, so it has no run: the gate's reason (#1794).
  harnessRefusal?: string;
}

const refusal = async (github: Octokit, repo: string, sha: string) => {
  const verdict = await latestCheck(github, repo, sha, GATE);
  if (verdict?.conclusion !== 'failure' || verdict.id === undefined) {
    return;
  }
  return harnessRefusal(github, repo, verdict.id);
};

const BEYOND_MAIN_TITLE = 'Failures beyond main';

// The list the newest "Main is green" check on a head wrote as an annotation; empty when it wrote none.
export const gateBeyondMain = async (github: Octokit, repo: string, sha: string): Promise<string[]> => {
  const { data } = await github.rest.checks.listForRef({ ...split(repo), ref: sha, check_name: GATE, per_page: 100 });
  const newest = data.check_runs.reduce<{ id: number } | undefined>((last, check) => (last && last.id > check.id ? last : check), undefined);
  if (!newest) {
    return [];
  }
  const { data: annotations } = await github.rest.checks.listAnnotations({ ...split(repo), check_run_id: newest.id, per_page: 100 });
  const listed = annotations.find(({ title }) => title === BEYOND_MAIN_TITLE)?.message ?? '';
  return listed.split('\n').filter(Boolean);
};

export const pullRequestThread = async (github: Octokit, repo: string, number: number): Promise<PullRequestThread> => {
  const [{ data }, comments] = await Promise.all([github.rest.pulls.get({ ...split(repo), pull_number: number }), humanComments(github, repo, number)]);
  const runCi = (data.labels ?? []).some(({ name }) => name === RUN_CI_LABEL);
  const run = runCi ? await headRun(github, repo, data.head.sha, WORKFLOW) : null;
  const failedRun = run && isRed(run) ? run : undefined;
  const beyondMain = failedRun ? await gateBeyondMain(github, repo, data.head.sha).catch(() => []) : [];
  const refused = runCi && run === null ? await refusal(github, repo, data.head.sha) : undefined;
  return {
    number,
    url: data.html_url,
    head: data.head.ref,
    base: data.base.ref,
    comments,
    runCi,
    ...(failedRun ? { failedRun } : {}),
    ...(beyondMain.length > 0 ? { beyondMain } : {}),
    ...(refused === undefined ? {} : { harnessRefusal: refused }),
  };
};
