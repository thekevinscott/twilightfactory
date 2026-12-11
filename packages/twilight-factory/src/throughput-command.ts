import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges, and trains landed, failed and split with their pass rate, on main per day, agent starts per issue and pull request, then the tokens tf agents spent per day and per agent, and the tests of trains that failed as flakes, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in local time; six days ago by default')
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since?: string; json?: boolean }) => {
      const [{ throughput, throughputTable, tokensTable, weekAgo }, { agentStartsTable }, { flakes, flakesTable }] = await Promise.all([
        import('./throughput.js'),
        import('./agent-starts.js'),
        import('./flakes.js'),
      ]);
      const first = since ?? weekAgo();
      const [report, flaky] = await Promise.all([throughput(process.cwd(), first), flakes(process.cwd(), first)]);
      const tables = [
        throughputTable(report.days),
        report.agents.length > 0 ? agentStartsTable(report.agents) : '',
        tokensTable(report.tokens),
        flakesTable(flaky),
      ]
        .filter(Boolean)
        .join('\n\n');
      process.stdout.write(`${json ? JSON.stringify({ ...report, flakes: flaky }, null, 2) : tables}\n`);
    });
