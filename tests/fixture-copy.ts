import { constants, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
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
