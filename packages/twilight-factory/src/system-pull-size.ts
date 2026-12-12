import { git, lines } from './train-refs.js';

// How big an open pull request is, for its card on the trains tab (#3381): from git over the head the train tick
// fetched, so no GitHub read per pull request. A head git doesn't hold yet gives none.

export interface SystemPullFile {
  path: string;
  additions: number;
  deletions: number;
}

export interface SystemPullSize {
  additions: number;
  deletions: number;
  commits: number;
  files: SystemPullFile[];
}

// A binary file's counts are `-`.
const count = (text: string | undefined) => Number.parseInt(text ?? '', 10) || 0;

export const pullSize = async (cwd: string, base: string, headSha: string): Promise<SystemPullSize | undefined> => {
  const from = `refs/remotes/origin/${base}`;
  try {
    const [numstat, commits] = await Promise.all([
      git(cwd, 'diff', '--numstat', '--no-renames', `${from}...${headSha}`),
      git(cwd, 'rev-list', '--count', `${from}..${headSha}`),
    ]);
    const files = lines(numstat).map(line => {
      const [additions, deletions, ...name] = line.split('\t');
      return { path: name.join('\t'), additions: count(additions), deletions: count(deletions) };
    });
    return {
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      commits: count(commits),
      files,
    };
  } catch {
    return undefined;
  }
};
