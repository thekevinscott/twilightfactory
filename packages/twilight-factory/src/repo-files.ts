import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// The file browser shows main's head, not the checkout's working tree (#1629).
const MAIN = 'origin/main';
const README = /^readme(?:\.(?:md|markdown|txt))?$/i;
// Bigger files, and binary ones, show no text.
const MAX_BYTES = 1024 * 1024;
const BINARY_PROBE = 8000;

export interface RepoEntryRow {
  name: string;
  type: 'tree' | 'blob' | 'commit';
}

export type RepoEntry =
  | { kind: 'tree'; path: string; entries: RepoEntryRow[]; readme: { name: string; text: string } | null }
  | { kind: 'blob'; path: string; size: number; text: string | null };

const git = async (cwd: string, args: string[]) => (await promisify(execFile)('git', args, { cwd, encoding: 'buffer', maxBuffer: 2 * MAX_BYTES })).stdout;

const text = async (cwd: string, args: string[]) => (await git(cwd, args)).toString('utf8').trim();

const ORDER = { tree: 0, commit: 0, blob: 1 };

const list = async (cwd: string, object: string) => {
  const out = (await git(cwd, ['ls-tree', '-z', object])).toString('utf8');
  return out
    .split('\0')
    .filter(Boolean)
    .flatMap(line => {
      const [meta = '', name = ''] = line.split('\t');
      const [, type] = meta.split(' ');
      return type === 'tree' || type === 'blob' || type === 'commit' ? [{ name, type } as RepoEntryRow] : [];
    })
    .sort((a, b) => ORDER[a.type] - ORDER[b.type] || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
};

const blob = async (cwd: string, object: string) => {
  const size = Number(await text(cwd, ['cat-file', '-s', object]));
  if (size > MAX_BYTES) {
    return { size, text: null };
  }
  const bytes = await git(cwd, ['cat-file', 'blob', object]);
  return { size, text: bytes.subarray(0, BINARY_PROBE).includes(0) ? null : bytes.toString('utf8') };
};

// A folder or file at main's head, by its path from the repo's root; undefined when main has no such path.
export const repoEntry = async (cwd: string, file: string): Promise<RepoEntry | undefined> => {
  const parts = file.split('/').filter(Boolean);
  if (parts.some(part => part === '.' || part === '..')) {
    return undefined;
  }
  const at = parts.join('/');
  const object = `${MAIN}:${at}`;
  const type = await text(cwd, ['cat-file', '-t', object]).catch(() => undefined);
  if (type === 'blob') {
    return { kind: 'blob', path: at, ...(await blob(cwd, object)) };
  }
  if (type !== 'tree') {
    return undefined;
  }
  const entries = await list(cwd, object);
  const found = entries.find(entry => entry.type === 'blob' && README.test(entry.name));
  const readme = found ? (await blob(cwd, `${MAIN}:${[...parts, found.name].join('/')}`)).text : null;
  return { kind: 'tree', path: at, entries, readme: found && readme !== null ? { name: found.name, text: readme } : null };
};
