import * as gh from 'twilight-gh';
import type { GitHub } from './implementors/action.js';
import { targetLastChange } from './implementors/agent.js';
import { commitDate, gateVerdict, harnessRefusal, headRun, type PullRequestFacts } from './pull-request-facts.js';
import type { Comment, OpenPullRequest, PullRequestTick } from './pull-request-tick.js';

// A bot that comments after each push would otherwise restart the agent after every delivery (#799).
export const comments = async (github: GitHub, repo: string, number: number): Promise<Comment[]> =>
  (await gh.pullRequestComments(github, repo, number)).filter(({ bot }) => !bot).map(({ id, body, createdAt }) => ({ id, body, createdAt }));

// A comment from gh's `issue_comment.created`, on a pull request whose comments were read. One not yet read gets it
// from that read.
export const addComment = (known: Map<number, Comment[]>, { issue, id, body, createdAt, bot }: gh.IssueComment) => {
  const list = known.get(issue);
  if (bot || !list || list.some(comment => comment.id === id)) {
    return;
  }
  list.push({ id, body, createdAt });
};

export const knownComments = async ({ github, repo, comments: known }: Pick<PullRequestTick, 'github' | 'repo' | 'comments'>, number: number) => {
  const cached = known?.get(number);
  if (cached) {
    return cached;
  }
  const read = await comments(github, repo, number);
  known?.set(number, read);
  return read;
};

export const latest = (times: string[]) => times.toSorted((a, b) => Date.parse(a) - Date.parse(b)).at(-1);

export const headPushed = (github: GitHub, repo: string, pr: OpenPullRequest, facts?: PullRequestFacts) => commitDate(github, repo, pr.headSha, facts);

export const tfCommented = (all: Comment[]) => latest(all.filter(comment => targetLastChange([comment]) === undefined).map(({ createdAt }) => createdAt));

// tf last acted at its latest comment or push; the head commit's date stands for the push.
export const newComments = async (tick: Pick<PullRequestTick, 'github' | 'repo' | 'comments' | 'facts'>, pr: OpenPullRequest) => {
  const { github, repo } = tick;
  const all = await knownComments(tick, pr.number);
  const others = targetLastChange(all);
  const tf = tfCommented(all);
  if (others === undefined || (tf !== undefined && Date.parse(tf) >= Date.parse(others))) {
    return false;
  }
  const pushedAt = await headPushed(github, repo, pr, tick.facts);
  return pushedAt === undefined || Date.parse(others) > Date.parse(pushedAt);
};

// Start an agent only once the gate has judged the run, or it starts before the verdict (#1200).
const gateHolds = async (github: GitHub, repo: string, pr: OpenPullRequest, runEnded: string, facts?: PullRequestFacts) => {
  const verdict = await gateVerdict(github, repo, pr.headSha, facts);
  return verdict?.conclusion === 'failure' && Date.parse(verdict.completedAt) > Date.parse(runEnded);
};

const lastActed = async (github: GitHub, repo: string, pr: OpenPullRequest, known?: Map<number, Comment[]>, facts?: PullRequestFacts) => {
  const all = await knownComments({ github, repo, comments: known }, pr.number);
  return latest([tfCommented(all), await headPushed(github, repo, pr, facts)].filter(at => at !== undefined));
};

const after = (at: string, acted: string | undefined) => acted === undefined || Date.parse(at) > Date.parse(acted);

// The gate refuses a head that changes the test harness before it dispatches a run, so that head never gets one (#1794).
// Only the annotation tells that refusal from a gate that dispatched the run and waits on it.
const harnessRefused = async (github: GitHub, repo: string, pr: OpenPullRequest, known?: Map<number, Comment[]>, facts?: PullRequestFacts) => {
  const verdict = await gateVerdict(github, repo, pr.headSha, facts);
  if (verdict?.conclusion !== 'failure' || verdict.id === undefined) {
    return false;
  }
  if (!after(verdict.completedAt, await lastActed(github, repo, pr, known, facts))) {
    return false;
  }
  return (await harnessRefusal(github, repo, verdict.id, facts)) !== undefined;
};

// Same rule as main: only a failure or a job timeout counts, and a run still going does not. It must also have finished
// after tf last acted, the rule newComments uses, or an agent that gave up with a comment restarts on the same run (#974).
export const ownTestsFailed = async (github: GitHub, repo: string, pr: OpenPullRequest, known?: Map<number, Comment[]>, facts?: PullRequestFacts) => {
  if (!pr.labels.includes(gh.RUN_CI_LABEL)) {
    return false;
  }
  const run = await headRun(github, repo, pr.headSha, facts);
  if (run === undefined) {
    return harnessRefused(github, repo, pr, known, facts);
  }
  if (run.status !== 'completed' || (run.conclusion !== 'failure' && run.conclusion !== 'timed_out')) {
    return false;
  }
  if (!after(run.updatedAt, await lastActed(github, repo, pr, known, facts))) {
    return false;
  }
  return gateHolds(github, repo, pr, run.updatedAt, facts);
};
