import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

export interface SimilarIssue {
  number: number;
  title: string;
  body: string | null;
  state: string | null;
  url: string | null;
}

// Cosine distance from the embeddings plugin's model, picked without a corpus to tune it on (#2661).
const MAX_DISTANCE = 0.4;
const NEAREST = 5;

// The loop's copies of the issues (#2659). This reads them with dirsql's CLI, not the loop's instance (#1474).
const ISSUES = '.twilightfactory/issues';

const run = promisify(execFile);
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

// The copies live in the main checkout, which a worktree's agent reaches through git's common dir.
const checkout = async (cwd: string) =>
  path.dirname((await run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' })).stdout.trim());

// The issues nearest the new one, under the threshold. The query is the one documented in tf's .dirsql.toml.
const similarIssues = async (cwd: string, title: string, body: string): Promise<SimilarIssue[]> => {
  const root = await checkout(cwd);
  const copies = await readdir(path.join(root, ISSUES)).catch(() => []);
  if (copies.every(name => !name.endsWith('.json'))) {
    return [];
  }
  const sql = `SELECT * FROM (
    SELECT content ->> 'number' AS number, content ->> 'title' AS title, content ->> 'body' AS body,
      content ->> 'state' AS state, content ->> 'url' AS url,
      vec_distance_cosine(embed(content ->> 'title' || char(10, 10) || coalesce(content ->> 'body', '')), embed(${literal(`${title}\n\n${body}`)})) AS distance
    FROM './${ISSUES}/*.json' WHERE content ->> 'title' IS NOT NULL ORDER BY distance LIMIT ${NEAREST}
  ) WHERE distance <= ${MAX_DISTANCE}`;
  const { stdout } = await run('uvx', ['--with', 'dirsql-plugin-embeddings', 'dirsql', 'query', sql, '--format', 'json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 300_000,
  });
  return (JSON.parse(stdout) as (SimilarIssue & { distance: number })[]).map(({ distance: _, ...issue }) => issue);
};

const prompt = (title: string, body: string, similar: SimilarIssue[]) =>
  [
    'Someone is about to file this issue:',
    '',
    `Title: ${title}`,
    body,
    '',
    'These issues already exist:',
    ...similar.flatMap(issue => ['', `#${issue.number} (${issue.state ?? 'unknown'}): ${issue.title}`, issue.body ?? '']),
    '',
    'Does one of them already ask for the same thing? Answer with one word: yes or no.',
  ].join('\n');

// Haiku's yes or no on whether the new issue already exists.
const alreadyFiled = async (cwd: string, title: string, body: string, similar: SimilarIssue[]): Promise<boolean> => {
  const { stdout } = await run('claude', ['--model', 'haiku', '-p', prompt(title, body, similar)], { cwd, encoding: 'utf8', timeout: 120_000 });
  return /^\W*yes\b/i.test(stdout);
};

// The issues to show the caller before filing, or none when haiku finds no duplicate (#2661). With no search there is
// nothing to judge, so it files; a failed judgement shows the issues and asks.
export const duplicatesOf = async (cwd: string, title: string, body: string, warn: (line: string) => void) => {
  const similar = await similarIssues(cwd, title, body).catch((error: unknown) => {
    warn(`tf: couldn't search for similar issues: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  });
  if (similar.length === 0 || !(await alreadyFiled(cwd, title, body, similar).catch(() => true))) {
    return [];
  }
  return similar.map(issue => ({ number: issue.number, title: issue.title, state: issue.state, url: issue.url }));
};
