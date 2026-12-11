import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges, and trains landed, failed and split with their pass rate, on main per day, agent starts per issue and pull request, then bugs filed and fixed, then the tokens tf agents spent per day and per agent, and the tests of trains that failed as flakes, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in local time; six days ago by default')
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since?: string; json?: boolean }) => {
      const [{ bugsTable, throughput, throughputTable, tokensTable, weekAgo }, { agentStartsTable }, { loopBugIssues }, { flakes, flakesTable }] =
        await Promise.all([import('./throughput.js'), import('./agent-starts.js'), import('./loop-asks.js'), import('./flakes.js')]);
      const first = since ?? weekAgo();
      const issues = await loopBugIssues(process.cwd()).catch(() => undefined);
      if (!issues) {
        process.stderr.write("tf: no loop answers here, so bugs aren't counted\n");
      }
      const [report, flaky] = await Promise.all([throughput(process.cwd(), first, issues), flakes(process.cwd(), first)]);
      const tables = [
        throughputTable(report.days),
        report.agents.length > 0 ? agentStartsTable(report.agents) : '',
        bugsTable(report.bugs),
        tokensTable(report.tokens),
        flakesTable(flaky),
      ]
        .filter(Boolean)
        .join('\n\n');
      process.stdout.write(`${json ? JSON.stringify({ ...report, flakes: flaky }, null, 2) : tables}\n`);
    });
