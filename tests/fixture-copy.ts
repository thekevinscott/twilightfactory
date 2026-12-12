import { constants, cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const templates = new Map<string, string>();

// Each fixture folder is built once a worker, the first time a test asks for it, and every test gets a copy: a reflink
// where the filesystem has them. Building a git repo spawns git five to seven times; a copy spawns nothing (#3657).
export const copied = (key: string, prefix: string, build: () => string) => {
  let template = templates.get(key);
  if (template === undefined) {
    template = build();
    templates.set(key, template);
  }
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cpSync(template, dir, { recursive: true, mode: constants.COPYFILE_FICLONE });
  return { template, dir };
};

// Git keeps absolute paths in a repo's config (a remote that is a bare repo beside it), in a worktree's `.git` file and in
// the repo's `worktrees/*/gitdir`. These are the files that hold them.
const pathFiles = new Set(['config', 'gitdir', '.git']);

const skipped = new Set(['objects', 'refs', 'logs', 'node_modules']);

const repoint = (dir: string, from: string, to: string) => {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipped.has(entry.name)) {
        repoint(file, from, to);
      }
    } else if (entry.isFile() && pathFiles.has(entry.name)) {
      const body = readFileSync(file, 'utf8');
      if (body.includes(from)) {
        writeFileSync(file, body.replaceAll(from, to));
      }
    }
  }
};

// A folder of git repos, bare origins and worktrees, built once a worker and copied into each test, with every path git
// stored pointing into the copy instead of the template (#3663).
export const copiedRepos = (key: string, prefix: string, build: () => string) => {
  const { template, dir } = copied(key, prefix, build);
  repoint(dir, template, dir);
  return dir;
};
