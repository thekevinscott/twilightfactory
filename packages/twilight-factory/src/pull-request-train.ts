import * as gh from 'twilight-gh';
import { loadConfig } from './config.js';
import { headPushed, knownComments, latest, tfCommented } from './pull-request-comments.js';
import type { OpenPullRequest, PullRequestTick } from './pull-request-tick.js';
import { trainCulprits } from './train.js';

export interface TrainView {
  train: boolean;
  culprits: Map<number, gh.Run>;
}

// A broken config leaves tf on the default, merging into main, as the train tick does.
export const trainViewOf = (tick: Pick<PullRequestTick, 'github' | 'repo' | 'cwd' | 'config'>) => async (): Promise<TrainView> => {
  const { github, repo, cwd, config = () => loadConfig(cwd) } = tick;
  if ((await config().catch(() => undefined))?.merge !== 'train') {
    return { train: false, culprits: new Map() };
  }
  // A failed read names no culprit this tick, so conflicts and comments still get their agents.
  const culprits = await trainCulprits({ cwd, github, repo }).catch((error: unknown) => {
    if (gh.isRateLimit(error)) {
      throw error;
    }
    return new Map<number, gh.Run>();
  });
  return { train: true, culprits };
};

// The failed train run that named it the culprit, when that run ended after tf last acted on it, as ownTestsFailed
// counts its own run.
export const culpritRun = async (
  tick: Pick<PullRequestTick, 'github' | 'repo' | 'comments' | 'facts'>,
  pr: OpenPullRequest,
  view: TrainView,
): Promise<gh.Run | undefined> => {
  const run = view.culprits.get(pr.number);
  if (run?.updatedAt === undefined) {
    return;
  }
  const all = await knownComments(tick, pr.number);
  const acted = latest([tfCommented(all), await headPushed(tick.github, tick.repo, pr, tick.facts)].filter(at => at !== undefined));
  return acted === undefined || Date.parse(run.updatedAt) > Date.parse(acted) ? run : undefined;
};
