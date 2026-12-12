import path from 'node:path';
import type { Command } from 'commander';

export const registerStopProcesses = (program: Command) =>
  program
    .command('stop-processes')
    .description('stop every process running in a worktree or started from a file in it, as when its agent ends')
    .argument('<dir>', 'the worktree')
    .action(async (dir: string) => (await import('./worktree-processes.js')).stopFrom(path.resolve(dir)));
