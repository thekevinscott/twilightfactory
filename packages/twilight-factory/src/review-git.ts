import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// One flag per folder: `.tf/review/<hash>/comment.toml`, images beside it (#1445).
export const REVIEW_FILES_DIR = '.tf/review';

export const git = async (cwd: string, args: string[], options: { env?: NodeJS.ProcessEnv; input?: string } = {}) => {
  const run = promisify(execFile)('git', args, { cwd, encoding: 'utf8', env: options.env });
  if (options.input !== undefined) {
    run.child.stdin?.end(options.input);
  }
  return (await run).stdout.trim();
};
