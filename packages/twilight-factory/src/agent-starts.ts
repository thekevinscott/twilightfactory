import { execFile } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { DirSQL } from 'dirsql';

export interface AgentStarts {
  target: string;
  starts: number;
  // Starts in the window other than the target's first.
  restarts: number;
  at: string[];
}

const HEAD = 64 * 1024;

const firstTimestamp = (file: string) => {
  const buffer = Buffer.alloc(HEAD);
  const fd = openSync(file, 'r');
  try {
    const read = readSync(fd, buffer, 0, HEAD, 0);
    const line = buffer.subarray(0, read).toString('utf8').split('\n')[0] ?? '';
    const at = Date.parse((JSON.parse(line) as { timestamp?: unknown }).timestamp as string);
    return Number.isNaN(at) ? undefined : at;
  } catch {
    // A transcript whose first line is still being written.
  } finally {
    closeSync(fd);
  }
};

const started = (file: string): Record<string, unknown>[] => {
  try {
    const { description } = JSON.parse(readFileSync(file, 'utf8')) as { description?: unknown };
    const at = firstTimestamp(file.replace(/\.meta\.json$/, '.jsonl'));
    return typeof description === 'string' && /^(?:issue|pr) #\d+$/.test(description) && at !== undefined ? [{ target: description, at }] : [];
  } catch {
    return [];
  }
};

// Claude Code keeps a session's transcripts under its config folder, in a folder named for the session's cwd: the
// main checkout, where the mod runs.
const projectFolder = async (cwd: string) => {
  const common = (await promisify(execFile)('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' })).stdout.trim();
  const checkout = realpathSync(path.dirname(common));
  return path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), '.claude'), 'projects', checkout.replace(/[^a-zA-Z0-9]/g, '-'));
};

// Every start of an issue's or pull request's agent is a fresh subagent with its own transcript (#1809), so the
// transcripts count the starts without tf storing any (#3219).
export const agentStarts = async (cwd: string, from: string): Promise<AgentStarts[]> => {
  const project = await projectFolder(cwd);
  if (!existsSync(project)) {
    return [];
  }
  const db = new DirSQL({
    root: project,
    tables: [
      {
        name: 'starts',
        ddl: 'CREATE TABLE starts (target TEXT, at INTEGER)',
        glob: '*/subagents/agent-*.meta.json',
        onFile: file => started(path.resolve(project, file)),
      },
    ],
  });
  try {
    await db.ready;
    const rows = (await db.query('SELECT target, at FROM starts ORDER BY at')) as { target: string; at: number }[];
    const since = Date.parse(from);
    const targets = new Map<string, AgentStarts>();
    for (const { target, at } of rows) {
      const seen = targets.get(target);
      const entry = seen ?? { target, starts: 0, restarts: 0, at: [] };
      if (at >= since) {
        entry.starts += 1;
        entry.restarts += seen ? 1 : 0;
        entry.at.push(new Date(at).toISOString());
      }
      targets.set(target, entry);
    }
    return [...targets.values()]
      .filter(({ starts }) => starts > 0)
      .sort((a, b) => b.starts - a.starts || a.target.localeCompare(b.target, 'en', { numeric: true }));
  } finally {
    db.close();
  }
};

// The most started only: a week has hundreds of agents, most started once.
const MOST_STARTED = 20;

export const agentStartsTable = (agents: AgentStarts[]) => {
  const rows = [
    ['agent', 'starts', 'restarts'],
    ...agents.slice(0, MOST_STARTED).map(({ target, starts, restarts }) => [target, String(starts), String(restarts)]),
  ];
  const widths = rows[0]?.map((_, column) => Math.max(...rows.map(row => (row[column] ?? '').length))) ?? [];
  return rows
    .map(row =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
};
