import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges on main and the median time from an issue opening to its merge per day, then the tokens tf agents spent per day and per agent, and the tests of trains that failed as flakes, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in UTC', new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10))
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since: string; json?: boolean }) => {
      const [{ throughput, throughputTable, tokensTable }, { loopOpenings }, { flakes, flakesTable }] = await Promise.all([
        import('./throughput.js'),
        import('./loop-asks.js'),
        import('./flakes.js'),
      ]);
      // With no loop running, merges still count; only their issue-to-merge times are missing (#3210).
      const opened = await loopOpenings(process.cwd()).catch(() => ({}));
      const [report, flaky] = await Promise.all([throughput(process.cwd(), since, opened), flakes(process.cwd(), since)]);
      const tables = [throughputTable(report.days), tokensTable(report.tokens), flakesTable(flaky)].filter(Boolean).join('\n\n');
      process.stdout.write(`${json ? JSON.stringify({ ...report, flakes: flaky }, null, 2) : tables}\n`);
    });
