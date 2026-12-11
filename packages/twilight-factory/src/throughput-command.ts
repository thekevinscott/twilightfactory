import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges, trains landed, failed and split with their pass rate, and the time main spent failing, on main per day, then the tokens tf agents spent per day and per agent, and the tests of trains that failed as flakes, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in local time; six days ago by default')
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since?: string; json?: boolean }) => {
      const [{ throughput, throughputTable, tokensTable, weekAgo, withFailing }, { loopFailing }, { flakes, flakesTable }] = await Promise.all([
        import('./throughput.js'),
        import('./loop-asks.js'),
        import('./flakes.js'),
      ]);
      const first = since ?? weekAgo();
      const [report, failing, flaky] = await Promise.all([
        throughput(process.cwd(), first),
        // The merges need no loop, so without one throughput still prints them (#1646).
        loopFailing(process.cwd(), first).catch((error: Error) => {
          process.stderr.write(`tf: no time failing: ${error.message}\n`);
        }),
        flakes(process.cwd(), first),
      ]);
      const full = failing ? { ...report, days: withFailing(report.days, failing, first), failing } : report;
      const tables = [throughputTable(full.days), tokensTable(full.tokens), flakesTable(flaky)].filter(Boolean).join('\n\n');
      process.stdout.write(`${json ? JSON.stringify({ ...full, flakes: flaky }, null, 2) : tables}\n`);
    });
