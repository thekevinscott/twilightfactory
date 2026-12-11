import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description('print merges, issues delivered, lines changed and the median gap between merges on main per day, changing nothing')
    .option('--since <day>', 'the first day, as YYYY-MM-DD in local time; six days ago by default')
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since?: string; json?: boolean }) => {
      const { throughput, throughputTable, weekAgo } = await import('./throughput.js');
      const report = await throughput(process.cwd(), since ?? weekAgo());
      process.stdout.write(`${json ? JSON.stringify(report, null, 2) : throughputTable(report.days)}\n`);
    });
