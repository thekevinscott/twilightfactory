import * as gh from 'twilight-gh';
import { scheduledAgents } from './scheduled-agents.js';

export interface Filed {
  at: string;
  source: string;
}

const labelNames = (labels: gh.ListedIssue['labels']) => labels.map(label => (typeof label === 'string' ? label : (label.name ?? '')));

// Who filed each issue, from what it carries: tf's failing-main fixer labels it red and a scheduled agent's carries its
// label. The rest go by author, and the orchestrator files as the bot, as do agents naming a blocker (#3246).
export const issuesFiled = async (cwd: string, github: Parameters<typeof gh.issuesFiledSince>[0], repo: string, since: string): Promise<Filed[]> => {
  const [issues, agents] = await Promise.all([gh.issuesFiledSince(github, repo, since), scheduledAgents(cwd)]);
  const byLabel = new Map(agents.map(({ label, name }) => [label, name]));
  return issues.map(issue => {
    const labels = labelNames(issue.labels);
    const agent = labels.map(label => byLabel.get(label)).find(Boolean);
    const source = labels.includes(gh.RED_LABEL) ? 'failing main' : (agent ?? issue.user?.login ?? 'unknown');
    return { at: issue.created_at, source };
  });
};
