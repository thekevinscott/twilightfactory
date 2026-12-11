import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed, the median gap between merges, trains landed, failed and split with their pass rate, the median time from an issue opening to its merge, and the time main spent failing, on main per day, agent starts per issue and pull request, then bugs filed and fixed, then the tokens tf agents spent per day and per agent, and the tests of trains that failed as flakes, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in local time; six days ago by default')
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since?: string; json?: boolean }) => {
      const [
        { bugsTable, throughput, throughputTable, tokensTable, weekAgo, withFailing },
        { agentStartsTable },
        { loopBugIssues, loopFailing, loopOpenings },
        { flakes, flakesTable },
      ] = await Promise.all([import('./throughput.js'), import('./agent-starts.js'), import('./loop-asks.js'), import('./flakes.js')]);
      const first = since ?? weekAgo();
      // With no loop running, merges still count; only their issue-to-merge times are missing (#3210).
      const opened = await loopOpenings(process.cwd()).catch(() => ({}));
      const issues = await loopBugIssues(process.cwd()).catch(() => undefined);
      if (!issues) {
        process.stderr.write("tf: no loop answers here, so bugs aren't counted\n");
      }
      const [report, failing, flaky] = await Promise.all([
        throughput(process.cwd(), first, opened, issues),
        // The merges need no loop, so without one throughput still prints them (#1646).
        loopFailing(process.cwd(), first).catch((error: Error) => {
          process.stderr.write(`tf: no time failing: ${error.message}\n`);
        }),
        flakes(process.cwd(), first),
      ]);
      const full = failing ? { ...report, days: withFailing(report.days, failing, first), failing } : report;
      const tables = [
        throughputTable(full.days),
        full.agents.length > 0 ? agentStartsTable(full.agents) : '',
        bugsTable(full.bugs),
        tokensTable(full.tokens),
        flakesTable(flaky),
      ]
        .filter(Boolean)
        .join('\n\n');
      process.stdout.write(`${json ? JSON.stringify({ ...full, flakes: flaky }, null, 2) : tables}\n`);
    });
