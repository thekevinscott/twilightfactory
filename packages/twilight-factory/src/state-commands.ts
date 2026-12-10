import type { Command } from 'commander';

// The read-only commands that ask tf's loop, and the release button's.
export const registerStateCommands = (program: Command) => {
  program
    .command('state')
    .description('print the state tf derives for this repository, changing nothing')
    .requiredOption('--json', 'as JSON')
    .option('--session <pid>', 'the Claude Code process asking, so the answer says whether it may write')
    .action(async ({ session }: { session?: string }) => {
      const { loopSnapshot } = await import('./loop-asks.js');
      process.stdout.write(`${JSON.stringify(await loopSnapshot(process.cwd(), session), null, 2)}\n`);
    });

  program
    .command('pane')
    .description("print the mod pane's snapshot: the state, settings and scheduled agents, changing nothing")
    .requiredOption('--json', 'as JSON')
    .option('--session <pid>', 'the Claude Code process asking, so the answer says whether it may write')
    .action(async ({ session }: { session?: string }) => {
      const { loopPane } = await import('./loop-asks.js');
      process.stdout.write(`${JSON.stringify(await loopPane(process.cwd(), session), null, 2)}\n`);
    });

  program
    .command('issue <number>')
    .description('print one issue with its body and comments, changing nothing')
    .requiredOption('--json', 'as JSON')
    .action(async (number: string) => {
      const [{ loopIssue }, { printMissing, targetNumber }] = await Promise.all([import('./loop-asks.js'), import('./missing.js')]);
      try {
        process.stdout.write(`${JSON.stringify(await loopIssue(process.cwd(), targetNumber('issue', number)), null, 2)}\n`);
      } catch (error) {
        printMissing(error);
      }
    });

  program
    .command('release')
    .description("cut the release the release button offers, at main's head <sha>")
    .argument('<sha>', "main's head, as `tf state --json` offers it")
    .action(async (sha: string) => {
      const { cutRelease } = await import('./state.js');
      try {
        process.stdout.write(`${await cutRelease(process.cwd(), sha)}\n`);
      } catch (error) {
        process.stderr.write(`tf: couldn't release: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      }
    });

  program
    .command('settings')
    .description("print this checkout's settings, from .twilightfactory/state.json, changing nothing")
    .requiredOption('--json', 'as JSON')
    .action(async () => {
      process.stdout.write(`${JSON.stringify(await (await import('./loop-asks.js')).loopSettings(process.cwd()))}\n`);
    });

  program
    .command('agents')
    .description('print each scheduled agent in agents/*/agent.json with its next cron fire, changing nothing')
    .requiredOption('--json', 'as JSON')
    .action(async () => {
      process.stdout.write(`${JSON.stringify(await (await import('./loop-asks.js')).loopAgents(process.cwd()))}\n`);
    });

  program
    .command('run-agent <name>')
    .description("ask tf's loop to run the scheduled agent in agents/<name>/ on its next tick")
    .requiredOption('--json', 'as JSON')
    .action(async (name: string) => {
      process.stdout.write(`${JSON.stringify(await (await import('./loop-asks.js')).loopRunAgent(process.cwd(), name))}\n`);
    });
};
