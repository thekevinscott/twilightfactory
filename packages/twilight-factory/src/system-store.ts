import type { DirSQL } from 'dirsql';
import type * as gh from 'twilight-gh';
import { database } from './dirsql.js';
import { ran } from './entity.js';

// The system tab's pull requests and issues, from tf's local copies of GitHub's, not GitHub (#3390, #3273).

const STORE_TABLES = new Set(['pull_requests', 'pull_request_fixes', 'issues']);

// A copy that changes with no machine run reads the view again, so an open tab shows it. One watch per checkout, never
// stopped: a stopped dirsql stream kept polling (#1227).
const watching = new Set<DirSQL>();

const watchStore = (db: DirSQL) => {
  if (watching.has(db)) {
    return;
  }
  watching.add(db);
  void (async () => {
    for await (const { table } of db.watch()) {
      if (table !== null && STORE_TABLES.has(table)) {
        ran();
      }
    }
  })().catch(() => {
    watching.delete(db);
  });
};

const text = (value: unknown) => (typeof value === 'string' ? value : '');

interface StoredDetail {
  title: string;
  body: string;
  closes: number[];
  conflicted: boolean;
}

// The open pull requests as tf's store last copied them from GitHub, each with the issues it closes.
export const storedPulls = async (cwd: string) => {
  const db = database(cwd);
  watchStore(db);
  const [rows, fixes] = await Promise.all([
    db.query("SELECT number, title, body, url, head, base, head_sha, draft, mergeable FROM pull_requests WHERE state = 'open'"),
    db.query(
      "SELECT fixes.pull_request, fixes.issue FROM pull_request_fixes AS fixes JOIN pull_requests ON pull_requests.number = fixes.pull_request WHERE pull_requests.state = 'open' ORDER BY fixes.issue",
    ),
  ]);
  const closes = new Map<number, number[]>();
  for (const { pull_request: number, issue } of fixes) {
    closes.set(Number(number), [...(closes.get(Number(number)) ?? []), Number(issue)]);
  }
  const listed: gh.OpenPull[] = rows.map(row => ({
    number: Number(row.number),
    nodeId: '',
    draft: row.draft === 1,
    head: text(row.head),
    base: text(row.base),
    headSha: text(row.head_sha),
    url: text(row.url),
    autoMerge: false,
    labels: [],
  }));
  const details = new Map<number, StoredDetail>(
    rows.map(row => [
      Number(row.number),
      { title: text(row.title), body: text(row.body), closes: closes.get(Number(row.number)) ?? [], conflicted: row.mergeable === 'conflicting' },
    ]),
  );
  return { listed, details };
};

export const storedOpenIssues = async (cwd: string): Promise<{ number: number; title: string; url: string }[]> =>
  (await database(cwd).query("SELECT number, title, url FROM issues WHERE state = 'open'")).map(row => ({
    number: Number(row.number),
    title: text(row.title),
    url: text(row.url),
  }));
