import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges, and trains landed, failed and split with their pass rate, on main per day, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in UTC', new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10))
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since: string; json?: boolean }) => {
      const { throughput, throughputTable } = await import('./throughput.js');
      const report = await throughput(process.cwd(), since);
      process.stdout.write(`${json ? JSON.stringify(report, null, 2) : throughputTable(report.days)}\n`);
    });
