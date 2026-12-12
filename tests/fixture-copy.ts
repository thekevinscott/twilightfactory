import { constants, cpSync, mkdtempSync } from 'node:fs';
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
