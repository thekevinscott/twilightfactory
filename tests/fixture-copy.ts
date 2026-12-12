import { constants, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inject } from 'vitest';
import { bareOrigin, TEMPLATE_REPO } from './fixture-templates.ts';

// Every test gets a copy of a template global setup built: a reflink where the filesystem has them (#3657, #3743).
const copy = (template: string, prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cpSync(template, dir, { recursive: true, mode: constants.COPYFILE_FICLONE });
  return dir;
};

const rewrite = (file: string, from: string, to: string) => writeFileSync(file, readFileSync(file, 'utf8').replaceAll(from, to));

// A repo of the test's own whose origin names `repo` over https.
export const copiedGitRepo = (repo: string) => {
  const dir = copy(inject('fixtureTemplates').git, 'tf-repo-');
  rewrite(path.join(dir, '.git', 'config'), `https://github.com/${TEMPLATE_REPO}.git`, `https://github.com/${repo}.git`);
  return dir;
};

// A checkout and its bare origin, at a path that ends in github.com/<repo>.git. The copy's origin is its own bare repo,
// never the template's.
export const copiedOriginRepo = (repo: string) => {
  const template = inject('fixtureTemplates').origin;
  const dir = copy(template, 'tf-origin-');
  const origin = bareOrigin(dir, repo);
  mkdirSync(path.dirname(origin), { recursive: true });
  renameSync(bareOrigin(dir, TEMPLATE_REPO), origin);
  rmdirSync(path.dirname(bareOrigin(dir, TEMPLATE_REPO)));
  const cwd = path.join(dir, 'checkout');
  rewrite(path.join(cwd, '.git', 'config'), bareOrigin(template, TEMPLATE_REPO), origin);
  return { cwd, origin };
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
const templates = new Map<string, string>();

export const copiedRepos = (key: string, prefix: string, build: () => string) => {
  let template = templates.get(key);
  if (template === undefined) {
    template = build();
    templates.set(key, template);
  }
  const dir = copy(template, prefix);
  repoint(dir, template, dir);
  return dir;
};
