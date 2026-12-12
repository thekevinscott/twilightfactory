import { type Command, Option } from 'commander';
import { registerPauseCommands } from './pause-commands.js';

const needsJson = (command: Command) => {
  if (!command.optsWithGlobals().json) {
    command.error("error: required option '--json' not specified");
  }
};

// The commands that ask tf's loop, and the release button's.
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

  // The one frontend for issues: show, list, search and file. The loop's issue backend answers reads (#2662).
  // `--json` is the parent's, so it parses on either side of a subcommand; commander would also demand a required
  // parent option under its subcommands, so each action checks it.
  const issue = program
    .command('issue')
    .description('print one issue with its body and comments, changing nothing')
    .argument('<number>', "the issue's number")
    .option('--json', 'as JSON')
    .configureHelp({ showGlobalOptions: true })
    .action(async (number: string, _options, command: Command) => {
      needsJson(command);
      const [{ loopIssue }, { printMissing, targetNumber }] = await Promise.all([import('./loop-asks.js'), import('./missing.js')]);
      try {
        process.stdout.write(`${JSON.stringify(await loopIssue(process.cwd(), targetNumber('issue', number)), null, 2)}\n`);
      } catch (error) {
        printMissing(error);
      }
    });

  issue
    .command('list')
    .description('print the issues, newest first, changing nothing')
    .addOption(new Option('--state <state>', 'which issues').choices(['open', 'closed', 'all']).default('open'))
    .option('--search <text>', 'only issues whose title or body holds this text, ignoring case')
    .action(async ({ state, search }: { state: string; search?: string }, command: Command) => {
      needsJson(command);
      const { loopIssues } = await import('./loop-asks.js');
      process.stdout.write(`${JSON.stringify(await loopIssues(process.cwd(), { state, search }), null, 2)}\n`);
    });

  issue
    .command('create')
    .description('file an issue and print its number and link')
    .requiredOption('--title <title>', "the issue's title")
    .option('--body <body>', "the issue's body", '')
    .option('--label <label...>', 'labels to add', [])
    .option('--confirm', 'file it even when a similar issue exists')
    .action(async ({ title, body, label, confirm }: { title: string; body: string; label: string[]; confirm?: boolean }, command: Command) => {
      needsJson(command);
      const [{ issueBackend }, { signedIn }, { duplicatesOf }] = await Promise.all([
        import('./issue-backend.js'),
        import('./state.js'),
        import('./issue-duplicates.js'),
      ]);
      const similar = confirm ? [] : await duplicatesOf(process.cwd(), title, body, line => process.stderr.write(`${line}\n`));
      if (similar.length > 0) {
        process.stdout.write(`${JSON.stringify({ similar }, null, 2)}\n`);
        process.stderr.write('tf: this issue may already exist; run again with --confirm to file it anyway\n');
        process.exitCode = 1;
        return;
      }
      try {
        const filed = await issueBackend(await signedIn(process.cwd()), process.cwd()).create({ title, body, labels: label });
        process.stdout.write(`${JSON.stringify(filed, null, 2)}\n`);
      } catch (error) {
        process.stderr.write(`tf: couldn't file the issue: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
      }
    });

  program
    .command('release')
    .description("cut the release the release button offers, at main's head <sha>")
    .argument('<sha>', "main's head, as `tf state --json` offers it")
    .action(async (sha: string) => {
      const [{ loopSnapshot }, { cutOffered }] = await Promise.all([import('./loop-asks.js'), import('./state.js')]);
      try {
        process.stdout.write(`${await cutOffered(process.cwd(), sha, (await loopSnapshot(process.cwd())).release)}\n`);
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
  registerPauseCommands(program);
};
