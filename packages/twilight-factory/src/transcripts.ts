import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { DirSQL } from 'dirsql';

// Claude Code keeps each subagent's transcript at <project>/<session>/subagents/agent-<id>.jsonl, with
// agent-<id>.meta.json beside it naming its folder and description. The mod reads when each was last written to tell
// a live subagent from a quiet one (#1060).
export interface Heard {
  agent: string;
  // The newest `timestamp` in the transcript, in milliseconds since the epoch.
  at: number;
  cwd: string | null;
  description: string | null;
}

const TAIL = 64 * 1024;

const tail = (file: string) => {
  const { size } = statSync(file);
  const length = Math.min(size, TAIL);
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buffer, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  return buffer.toString('utf8');
};

const lastTimestamp = (text: string) => {
  let last: number | undefined;
  for (const line of text.split('\n')) {
    try {
      const at = Date.parse((JSON.parse(line) as { timestamp?: unknown }).timestamp as string);
      if (!Number.isNaN(at) && (last === undefined || at > last)) {
        last = at;
      }
    } catch {
      // A line cut by the tail, or one still being written.
    }
  }
  return last;
};

const meta = (file: string) => {
  try {
    const { cwd, description } = JSON.parse(readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')) as { cwd?: unknown; description?: unknown };
    return { cwd: typeof cwd === 'string' ? cwd : null, description: typeof description === 'string' ? description : null };
  } catch {
    return { cwd: null, description: null };
  }
};

const heard = (file: string): Record<string, unknown>[] => {
  const at = lastTimestamp(tail(file));
  if (at === undefined) {
    return [];
  }
  const row: Heard = {
    agent: path
      .basename(file)
      .replace(/^agent-/, '')
      .replace(/\.jsonl$/, ''),
    at,
    ...meta(file),
  };
  return [{ ...row }];
};

// Prints a line per transcript as it stands, then one each time a transcript is written to, until stopped.
export const followTranscripts = async (project: string, write: (row: Heard) => void) => {
  const db = new DirSQL({
    root: project,
    tables: [
      {
        name: 'transcripts',
        ddl: 'CREATE TABLE transcripts (agent TEXT, at INTEGER, cwd TEXT, description TEXT)',
        glob: '*/subagents/agent-*.jsonl',
        onFile: file => heard(path.resolve(project, file)),
      },
    ],
  });
  try {
    await db.startWatcher();
    const rows = await db.query('SELECT agent, at, cwd, description FROM transcripts');
    for (const row of rows) {
      write(row as unknown as Heard);
    }
    for await (const { action, row } of db.watch()) {
      if ((action === 'insert' || action === 'update') && row) {
        write(row as unknown as Heard);
      }
    }
  } finally {
    db.close();
  }
};
