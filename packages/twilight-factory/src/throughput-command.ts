import type { Command } from 'commander';
import type { Flakes } from './flakes.js';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges, and trains landed, failed and split with their pass rate, on main per day, then the tokens tf agents spent per day and per agent, and the tests of trains that failed as flakes, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in UTC', new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10))
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since: string; json?: boolean }) => {
      const { throughput, throughputTable, tokensTable } = await import('./throughput.js');
      const [{ flakesTable }, { loopFlakes }] = await Promise.all([import('./flakes.js'), import('./loop-asks.js')]);
      // Without a loop to ask, there are no flakes to count.
      const [report, flaky] = await Promise.all([
        throughput(process.cwd(), since),
        loopFlakes(process.cwd(), since).then(
          body => body as unknown as Flakes,
          (): Flakes => ({ days: [], tests: [] }),
        ),
      ]);
      const tables = [throughputTable(report.days), tokensTable(report.tokens), flakesTable(flaky)].filter(Boolean).join('\n\n');
      process.stdout.write(`${json ? JSON.stringify({ ...report, flakes: flaky }, null, 2) : tables}\n`);
    });
