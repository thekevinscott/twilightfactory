import path from 'node:path';
import { worktreesDir } from './agent-worktree.js';
import { database } from './dirsql.js';

// Pi runs tf's loop in its own process, so the checkout's one instance is Pi's.
// dirsql writes a warning to the terminal for each table with no files yet. Opened after Pi draws, they land over its
// footer and Pi never repaints those rows, so the checkout's one instance opens first.
export const openDatabase = async (cwd: string) => {
  const root = await worktreesDir(cwd).then(path.dirname, () => undefined);
  if (root) {
    await database(root).ready.catch(() => undefined);
  }
};
