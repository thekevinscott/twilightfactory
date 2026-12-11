import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed and the median gap between merges on main per day, then bugs filed and fixed, then the tokens tf agents spent per day and per agent, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in UTC', new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10))
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since: string; json?: boolean }) => {
      const [{ bugsTable, throughput, throughputTable, tokensTable }, { loopBugIssues }] = await Promise.all([
        import('./throughput.js'),
        import('./loop-asks.js'),
      ]);
      const issues = await loopBugIssues(process.cwd()).catch(() => undefined);
      if (!issues) {
        process.stderr.write("tf: no loop answers here, so bugs aren't counted\n");
      }
      const report = await throughput(process.cwd(), since, issues);
      const tables = [throughputTable(report.days), bugsTable(report.bugs), tokensTable(report.tokens)].join('\n\n');
      process.stdout.write(`${json ? JSON.stringify(report, null, 2) : tables}\n`);
    });
