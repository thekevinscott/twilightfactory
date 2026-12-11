import type { Command } from 'commander';
import type { Flakes } from './flakes.js';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges, the median wait from last push to landing, and trains landed, failed and split with their pass rate, on main per day, then the tokens tf agents spent per day and per agent, and the tests of trains that failed as flakes, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in local time; six days ago by default')
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since?: string; json?: boolean }) => {
      const { throughput, throughputTable, tokensTable, weekAgo } = await import('./throughput.js');
      const [{ flakesTable }, { loopFlakes }] = await Promise.all([import('./flakes.js'), import('./loop-asks.js')]);
      const first = since ?? weekAgo();
      // Without a loop to ask, there are no flakes to count.
      const [report, flaky] = await Promise.all([
        throughput(process.cwd(), first),
        loopFlakes(process.cwd(), first).then(
          body => body as unknown as Flakes,
          (): Flakes => ({ days: [], tests: [] }),
        ),
      ]);
      const tables = [throughputTable(report.days), tokensTable(report.tokens), flakesTable(flaky)].filter(Boolean).join('\n\n');
      process.stdout.write(`${json ? JSON.stringify({ ...report, flakes: flaky }, null, 2) : tables}\n`);
    });
