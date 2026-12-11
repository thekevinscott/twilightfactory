import type { Command } from 'commander';

export const registerThroughput = (program: Command) =>
  program
    .command('throughput')
    .description(
      'print merges, issues delivered, lines changed and the median gap between merges on main per day, agent starts per issue and pull request, then the tokens tf agents spent per day and per agent, changing nothing',
    )
    .option('--since <day>', 'the first day, as YYYY-MM-DD in UTC', new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10))
    .option('--json', 'as JSON')
    .action(async ({ since, json }: { since: string; json?: boolean }) => {
      const [{ throughput, throughputTable, tokensTable }, { agentStartsTable }] = await Promise.all([import('./throughput.js'), import('./agent-starts.js')]);
      const report = await throughput(process.cwd(), since);
      const tables = [throughputTable(report.days), ...(report.agents.length > 0 ? [agentStartsTable(report.agents)] : []), tokensTable(report.tokens)];
      process.stdout.write(`${json ? JSON.stringify(report, null, 2) : tables.join('\n\n')}\n`);
    });
