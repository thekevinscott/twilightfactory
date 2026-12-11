import * as gh from 'twilight-gh';
import { type FixTrainInput, TRAIN_WORKFLOW } from './fix-train.js';
import { comments, tfCommented } from './pull-request-comments.js';
import { isAncestor, MAIN, ridersOf, runOf } from './train-refs.js';

type GitHub = ReturnType<typeof gh.client>;

// Comments are read only for a lone member whose run failed and whose fix train main has passed, the one case they decide.
export const fixTrainInput = async (
  cwd: string,
  github: GitHub,
  repo: string,
  ref: string,
  pulls: number[],
  headSha: string,
  known?: gh.Run | null,
  conflicting = false,
  read: typeof comments = comments,
) => {
  const found = known === undefined ? await gh.headRun(github, repo, headSha, TRAIN_WORKFLOW) : known;
  const run = runOf(found);
  const current = await isAncestor(cwd, MAIN, ref);
  const riders = await ridersOf(cwd, ref);
  const [only] = pulls;
  const answeredAt =
    found && run === 'failed' && !current && pulls.length === 1 && riders <= 1 && only !== undefined ? tfCommented(await read(github, repo, only)) : undefined;
  const answered = answeredAt !== undefined && found?.updatedAt !== undefined && Date.parse(answeredAt) > Date.parse(found.updatedAt);
  const input: FixTrainInput = { pulls, riders, current, conflicting, run, answered };
  return { input, run: found };
};
