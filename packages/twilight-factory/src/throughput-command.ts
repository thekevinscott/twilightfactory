import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges and the time main spent failing per day, then the tokens tf agents spent per day and per agent, and the tests of trains that failed as flakes, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in UTC', new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10))
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since: string; json?: boolean }) => {
      const [{ throughput, throughputTable, tokensTable, withFailing }, { loopFailing }, { flakes, flakesTable }] = await Promise.all([
        import('./throughput.js'),
        import('./loop-asks.js'),
        import('./flakes.js'),
      ]);
      const [report, failing, flaky] = await Promise.all([
        throughput(process.cwd(), since),
        // The merges need no loop, so without one throughput still prints them (#1646).
        loopFailing(process.cwd(), since).catch((error: Error) => {
          process.stderr.write(`tf: no time failing: ${error.message}\n`);
        }),
        flakes(process.cwd(), since),
      ]);
      const full = failing ? { ...report, days: withFailing(report.days, failing, since), failing } : report;
      const tables = [throughputTable(full.days), tokensTable(full.tokens), flakesTable(flaky)].filter(Boolean).join('\n\n');
      process.stdout.write(`${json ? JSON.stringify({ ...full, flakes: flaky }, null, 2) : tables}\n`);
    });
