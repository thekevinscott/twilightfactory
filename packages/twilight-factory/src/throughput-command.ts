import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges, and trains landed, failed and split with their pass rate, on main per day, then the tokens tf agents spent per day and per agent, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in UTC', new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10))
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since: string; json?: boolean }) => {
      const { throughput, throughputTable, tokensTable } = await import('./throughput.js');
      const report = await throughput(process.cwd(), since);
      const tables = [throughputTable(report.days), tokensTable(report.tokens)].join('\n\n');
      process.stdout.write(`${json ? JSON.stringify(report, null, 2) : tables}\n`);
    });
