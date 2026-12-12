import type { Command } from 'commander';

const COMMANDS = [
  ['pause', "stop tf's loop's machines and drop what they hold, keeping the loop and its socket"],
  ['resume', "start a paused loop's machines again on the repo and GitHub as they are now"],
] as const;

// Specs share one loop per file and reset it between tests through these (#3669).
export const registerPauseCommands = (program: Command) => {
  for (const [command, about] of COMMANDS) {
    program
      .command(command)
      .description(about)
      .action(async () => {
        const [{ askLoop }, { githubRepo }] = await Promise.all([import('./active-session.js'), import('./github-repo.js')]);
        const repo = await githubRepo(process.cwd());
        const answer = await askLoop(repo, 'POST', `/${command}`).catch(() => undefined);
        if (!answer) {
          process.stderr.write(`tf: no loop answers for ${repo}\n`);
          process.exitCode = 2;
          return;
        }
        if (answer.status !== 200) {
          process.stderr.write(`tf: couldn't ${command}: ${String(answer.body.error)}\n`);
          process.exitCode = 1;
        }
      });
  }
};
