import * as gh from 'twilight-gh';
import { database } from './dirsql.js';
import { scheduledAgents } from './scheduled-agents.js';

export interface Filed {
  at: string;
  source: string;
}

const labelsOf = (json: unknown): string[] => {
  try {
    const labels = JSON.parse(String(json));
    return Array.isArray(labels) ? labels.map(String) : [];
  } catch {
    return [];
  }
};

// Who filed each issue, from tf's local copy of the issues (#3273): tf's failing-main fixer labels it red and a
// scheduled agent's carries its label. The rest go by author, and the orchestrator files as the bot, as do agents naming
// a blocker (#3246).
export const issuesFiled = async (cwd: string, since: string): Promise<Filed[]> => {
  const db = database(cwd);
  await db.ready;
  const [rows, agents] = await Promise.all([
    db.query('SELECT labels, author, created_at FROM issues WHERE created_at >= ? ORDER BY created_at', [since]),
    scheduledAgents(cwd),
  ]);
  const byLabel = new Map(agents.map(({ label, name }) => [label, name]));
  return rows.map(row => {
    const labels = labelsOf(row.labels);
    const agent = labels.map(label => byLabel.get(label)).find(Boolean);
    const source = labels.includes(gh.RED_LABEL) ? 'failing main' : (agent ?? (row.author ? String(row.author) : 'unknown'));
    return { at: String(row.created_at), source };
  });
};
