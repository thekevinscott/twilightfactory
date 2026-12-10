import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'smol-toml';
import * as gh from 'twilight-gh';
import { type GitHub, git } from './implementors/action.js';

// What merged into main since an agent's last run, for an agent whose agent.json sets `merged` (#1925).
export const MERGED_DIR = '.state/merged';

const TRAIN_MERGE = /^Merge pull request #\d+ from \S+\/train(?:-fix-\d+)?$/;
const TRAIN_PULL = /^(?:Fix train|Train): pull request #(?<number>\d+)(?: from \S+)?$/;
const PULL_MERGE = /^Merge pull request #(?<number>\d+) from /;
const SQUASHED = /\(#(?<number>\d+)\)$/;
const CLOSES = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(?<number>\d+)/gi;
const FLAG_FILE = /^\.tf\/review\/[^/]+\/comment\.toml$/;
// biome-ignore lint/security/noSecrets: git's empty tree, the base of a root commit.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const LOG_FORMAT = ['--format=%H', '%P', '%s'].join('%x09');

// A day's diff can pass execFile's 1 MB default.
const diff = async (dir: string, base: string, sha: string) =>
  (await promisify(execFile)('git', ['diff', '--no-renames', base, sha], { cwd: dir, maxBuffer: 256 * 1024 * 1024 })).stdout;

interface Landed {
  number: number | undefined;
  sha: string;
  subject: string;
  base: string;
  train: boolean;
}

interface ChangedFile {
  status: string;
  file: string;
  added: number;
  deleted: number;
}

interface Flag {
  level: number;
  comment: string;
  where: string | undefined;
}

interface Entry extends Landed {
  key: string;
  files: ChangedFile[];
  flags: Flag[];
  size: number;
  reasons: string[];
  docsOnly: boolean;
}

interface Thread {
  title: string;
  body: string;
}

const commits = async (dir: string, range: string[]) =>
  (await git(dir, 'log', '--first-parent', LOG_FORMAT, ...range))
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [sha = '', parents = '', subject = ''] = line.split('\t');
      return { sha, parents: parents.split(' ').filter(Boolean), subject };
    });

const trainPulls = async (dir: string, base: string, train: string): Promise<Landed[]> => {
  const pulls = await commits(dir, [`${base}..${train}`]);
  return pulls.flatMap(({ sha, parents: [parent], subject }) => {
    const number = TRAIN_PULL.exec(subject)?.groups?.number;
    return number && parent ? [{ number: Number(number), sha, subject, base: parent, train: true }] : [];
  });
};

// Main's first-parent history since `since`: a train's merge lands each pull request it carried, anything else
// landed without one.
const landed = async (dir: string, since: string): Promise<Landed[]> => {
  const onMain = await commits(dir, [`--since=${since}`, 'origin/main']);
  const found = await Promise.all(
    onMain.map(({ sha, parents: [base = EMPTY_TREE, merged], subject }) => {
      if (merged && TRAIN_MERGE.test(subject)) {
        return trainPulls(dir, base, merged);
      }
      const number = (merged ? PULL_MERGE : SQUASHED).exec(subject)?.groups?.number;
      return [{ number: number === undefined ? undefined : Number(number), sha, subject, base, train: false }];
    }),
  );
  return found.flat();
};

const changedFiles = async (dir: string, base: string, sha: string): Promise<ChangedFile[]> => {
  const rows = (text: string) =>
    text
      .split('\n')
      .filter(Boolean)
      .map(line => line.split('\t'));
  const statuses = new Map(rows(await git(dir, 'diff', '--no-renames', '--name-status', base, sha)).map(([status = '', file = '']) => [file, status]));
  return rows(await git(dir, 'diff', '--no-renames', '--numstat', base, sha)).map(([added = '0', deleted = '0', file = '']) => ({
    status: statuses.get(file) ?? 'M',
    file,
    added: Number(added) || 0,
    deleted: Number(deleted) || 0,
  }));
};

const locate = (file: unknown, line: unknown) => {
  if (typeof file !== 'string') {
    return;
  }
  return typeof line === 'number' ? [file, line].join(':') : file;
};

const flagOf = async (dir: string, sha: string, file: string): Promise<Flag[]> => {
  try {
    const flag = parse(await git(dir, 'show', [sha, file].join(':')));
    return typeof flag.level === 'number' && typeof flag.comment === 'string'
      ? [{ level: flag.level, comment: flag.comment, where: locate(flag.file, flag.line) }]
      : [];
  } catch {
    // A flag that doesn't parse is left out.
    return [];
  }
};

const flagsOf = async (dir: string, sha: string, files: ChangedFile[]): Promise<Flag[]> => {
  const added = files.filter(({ status, file }) => status === 'A' && FLAG_FILE.test(file));
  const flags = await Promise.all(added.map(({ file }) => flagOf(dir, sha, file)));
  return flags.flat().sort((a, b) => a.level - b.level);
};

const reasonsOf = (landing: Landed, files: ChangedFile[], flags: Flag[]) => {
  const high = flags.filter(({ level }) => level <= 1).length;
  return [
    landing.train ? '' : 'landed without a train',
    high > 0 ? `${high} flag(s) at level 0 or 1` : '',
    files.some(({ file }) => file.startsWith('packages/state-machines/')) ? 'changes a state machine' : '',
    files.some(({ status, file }) => file.startsWith('tests/specs/') && status !== 'A') ? 'changes or deletes a spec' : '',
  ].filter(Boolean);
};

const tier = ({ reasons, docsOnly }: Entry) => {
  if (reasons.length > 0) {
    return 0;
  }
  return docsOnly ? 2 : 1;
};

const entryOf = async (dir: string, landing: Landed): Promise<Entry> => {
  const files = await changedFiles(dir, landing.base, landing.sha);
  const flags = await flagsOf(dir, landing.sha, files);
  const content = files.filter(({ file }) => !FLAG_FILE.test(file));
  return {
    ...landing,
    key: landing.number === undefined ? landing.sha.slice(0, 8) : String(landing.number),
    files,
    flags,
    size: files.reduce((sum, { added, deleted }) => sum + added + deleted, 0),
    reasons: reasonsOf(landing, files, flags),
    docsOnly: content.length > 0 && content.every(({ file }) => file.endsWith('.md')),
  };
};

const flagLine = ({ level, comment, where }: Flag) => (where ? `- level ${level}, \`${where}\`: ${comment}` : `- level ${level}: ${comment}`);

const issueLines = (body: string, issues: Map<number, Thread>) => {
  const numbers = new Set(Array.from(body.matchAll(CLOSES), match => Number(match.groups?.number)));
  return Array.from(numbers, number => {
    const issue = issues.get(number);
    const heading = issue ? `### Issue #${number}: ${issue.title}` : `### Issue #${number}`;
    return ['', heading, '', issue?.body.trim() || '(not in the recently closed issues tf read)'];
  }).flat();
};

const section = (entry: Entry, pull: Thread | undefined, issues: Map<number, Thread>) => {
  const heading = entry.number === undefined ? `## ${entry.key} ${entry.subject}` : `## #${entry.number} ${pull?.title ?? entry.subject}`;
  const added = entry.files.reduce((sum, { added: count }) => sum + count, 0);
  const landedHow = entry.train ? 'in a train' : 'without a train, as an admin merge or a direct push';
  const lines = [
    heading,
    '',
    `- Landed: ${landedHow}, as ${entry.sha.slice(0, 8)}`,
    `- Size: +${added} -${entry.size - added} in ${entry.files.length} files`,
    ...(entry.reasons.length > 0 ? [`- Why first: ${entry.reasons.join('; ')}`] : []),
    ...(entry.docsOnly ? ['- Docs only'] : []),
    `- Diff: \`${MERGED_DIR}/${entry.key}.diff\``,
  ];
  if (entry.flags.length > 0) {
    lines.push('', '### Flags', '', ...entry.flags.map(flagLine));
  }
  lines.push('', '### Files', '', ...entry.files.map(({ status, file, added: plus, deleted }) => `- ${status} \`${file}\` (+${plus} -${deleted})`));
  if (pull?.body.trim()) {
    lines.push('', '### Pull request body', '', pull.body.trim());
  }
  lines.push(...issueLines(pull?.body ?? '', issues));
  return lines.join('\n');
};

// Writes brief.md, ranked, and one <number>.diff per pull request. GitHub is read twice per run, not per pull request.
export const writeMergedBrief = async (github: GitHub, repo: string, dir: string, since: string) => {
  const root = path.join(dir, MERGED_DIR);
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  const landings = await landed(dir, since);
  const entries = await Promise.all(landings.map(landing => entryOf(dir, landing)));
  await Promise.all(entries.map(async entry => writeFile(path.join(root, `${entry.key}.diff`), await diff(dir, entry.base, entry.sha))));
  entries.sort((a, b) => tier(a) - tier(b) || b.size - a.size);
  const [pulls, closed] = entries.length > 0 ? await Promise.all([gh.recentPullRequests(github, repo), gh.closedIssueList(github, repo, 100)]) : [[], []];
  const pullBodies = new Map(pulls.map(pull => [pull.number, { title: pull.title, body: pull.body ?? '' }]));
  const issues = new Map(closed.filter(issue => !issue.pull_request).map(issue => [issue.number, { title: issue.title, body: issue.body ?? '' }]));
  const order =
    entries.length === 0
      ? 'Nothing merged.'
      : 'Ranked: landed without a train, flags at level 0 or 1, state machine changes and changed or deleted specs first; then by size; docs-only changes last.';
  const body = entries.map(entry => section(entry, entry.number === undefined ? undefined : pullBodies.get(entry.number), issues));
  const title = `# Merged into main since ${since}`;
  await writeFile(path.join(root, 'brief.md'), `${[title, order, ...body].join('\n\n')}\n`);
};
