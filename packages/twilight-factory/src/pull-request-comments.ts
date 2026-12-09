import * as gh from 'twilight-gh';
import type { GitHub } from './implementors/action.js';
import { targetLastChange } from './implementors/agent.js';
import { commitDate, type PullRequestFacts } from './pull-request-facts.js';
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
