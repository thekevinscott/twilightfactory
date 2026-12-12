import * as gh from 'twilight-gh';
import type { AgentRequests } from './agent-requests.js';
import type { Config } from './config.js';
import { entity } from './entity.js';
import { pullRequestFacts } from './pull-request-facts.js';
import { type Comment, tickPullRequestNumber, tickPullRequests } from './pull-request-tick.js';
import { unlessRateLimit } from './rate-limit.js';

interface PullRequestRuns {
  cwd: string;
  config: () => Promise<Config>;
  requests: AgentRequests | undefined;
  clientFor: (token: string) => ReturnType<typeof gh.client>;
  whenSignedIn: (run: (token: string, repo: string) => Promise<unknown>) => () => Promise<void>;
  notify: (text: string) => void;
  endWatched?: (number: number) => void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const pullRequestRuns = ({ cwd, config, requests, clientFor, whenSignedIn, notify, endWatched }: PullRequestRuns) => {
  // Every refresh tries again, so each failure is shown once.
  const pullRequestWarnings = new Set<string>();
  const pullRequestFailed = (number: number, error: unknown) => {
    const line = `tf: pull request #${number}: ${message(error)}`;
    if (!(gh.isRateLimit(error) || pullRequestWarnings.has(line))) {
      notify(line);
    }
    pullRequestWarnings.add(line);
  };

  // Pull requests whose events asked for their machine alone (#1112), and whether every open one's is due.
  const eventPullRequests = new Set<number>();
  let everyPullRequest = false;
  // Each open pull request's comments, from one read and then gh's events.
  const pullRequestComments = new Map<number, Comment[]>();
  // Each open pull request's commit dates, from one read and then gh's events (#1402).
  const facts = pullRequestFacts();
  const runPullRequests = entity(
    whenSignedIn(async (token, repo) => {
      const tick = {
        github: clientFor(token),
        repo,
        cwd,
        requests,
        onAgentEnd: (number: number) => void pullRequest(number),
        ...(endWatched ? { onEndWatched: endWatched } : {}),
        comments: pullRequestComments,
        facts,
        config,
      };
      const every = everyPullRequest;
      const numbers = [...eventPullRequests];
      everyPullRequest = false;
      eventPullRequests.clear();
      if (every) {
        await tickPullRequests(tick, pullRequestFailed).catch(unlessRateLimit(error => notify(`tf: pull requests: ${message(error)}`)));
        return;
      }
      for (const number of numbers) {
        await tickPullRequestNumber(tick, number).catch((error: unknown) => pullRequestFailed(number, error));
      }
    }),
  );
  // One run at a time, so an event's run never overlaps the tick over every open pull request.
  const pullRequest = (number?: number) => {
    if (number === undefined) {
      everyPullRequest = true;
    } else {
      eventPullRequests.add(number);
    }
    return runPullRequests();
  };
  return { pullRequest, comments: pullRequestComments, facts };
};
