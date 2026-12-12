import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

interface Landed {
  at: string;
  head: string | undefined;
}

// Git has no push times, so a pull request's last push is read as its head commit's time (#3217).
export const waited = async <T extends Landed>(cwd: string, found: T[]) => {
  const heads = [...new Set(found.flatMap(({ head }) => (head ? [head] : [])))];
  const pushed = new Map(
    heads.length > 0
      ? (await promisify(execFile)('git', ['show', '-s', '--format=%H %cI', ...heads], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout
          .trim()
          .split('\n')
          .map(line => line.split(' ') as [string, string])
      : [],
  );
  return found.map(({ head, ...merge }) => {
    const at = head ? pushed.get(head) : undefined;
    return Object.assign(merge, { waitMinutes: at ? Math.max(0, Math.round((Date.parse(merge.at) - Date.parse(at)) / 60_000)) : null });
  });
};
