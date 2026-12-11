import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed and the median gap between merges on main per day, then the tokens tf agents spent per day and per agent, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in local time; six days ago by default')
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since?: string; json?: boolean }) => {
      const { throughput, throughputTable, tokensTable, weekAgo } = await import('./throughput.js');
      const report = await throughput(process.cwd(), since ?? weekAgo());
      const tables = [throughputTable(report.days), tokensTable(report.tokens)].join('\n\n');
      process.stdout.write(`${json ? JSON.stringify(report, null, 2) : tables}\n`);
    });
