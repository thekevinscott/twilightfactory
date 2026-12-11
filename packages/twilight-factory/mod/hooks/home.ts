import type { EngineInterface } from 'claude-code';

type Runs = Pick<EngineInterface, 'process' | 'fs'>;
type Init = Parameters<EngineInterface['process']['run']>[1];

// tf removes a merged issue's worktree, even one a session sits in, and a command can't start in a folder that is
// gone (#903). So every command runs from the repository's main checkout, found while the session's folder exists.
let home: string | undefined;

export async function findHome($: Pick<EngineInterface, 'process'>, cwd: string) {
  const git = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd }).catch(() => undefined);
  home = git?.exitCode === 0 ? git.stdout.trim().replace(/\/\.git$/, '') : cwd;
  return home;
}

// posix_spawn's ENOENT names the command even when the folder is what's missing.
async function missing($: Runs, cwd: string | undefined, error: unknown): Promise<never> {
  if (cwd && !(await $.fs.exists(cwd).catch(() => true))) {
    throw new Error(`folder ${cwd} does not exist`, { cause: error });
  }
  throw error;
}

export function run($: Runs, argv: readonly string[], init?: Init) {
  const cwd = init?.cwd ?? home;
  return $.process.run(argv, { ...init, cwd }).catch((error: unknown) => missing($, cwd, error));
}

export function spawn($: Runs, request: Parameters<EngineInterface['process']['spawn']>[0]) {
  return $.process.spawn({ ...request, cwd: request.cwd ?? home });
}
