import { runFile } from './run-file.js';

// One flag per folder: `.tf/review/<hash>/comment.toml`, images beside it (#1445).
export const REVIEW_FILES_DIR = '.tf/review';

export const git = async (cwd: string, args: string[], { env, input }: { env?: NodeJS.ProcessEnv; input?: string } = {}) =>
  (await runFile('git', args, { cwd, env, input })).stdout.trim();
