import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { promisify } from "node:util";
import type { TestCase } from "vitest/node";

export interface NewTest {
  file: string;
  line: number;
  describe: string[];
  name: string;
  source: string;
}

const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;

const indent = (line: string) => line.length - line.trimStart().length;

// Vitest reports where a test starts, not where it ends. Specs are Biome-formatted, so the call
// runs until the next line back at its own indent, and takes that line when it closes the call.
const sourceAt = (lines: string[], start: number) => {
  const own = indent(lines[start] ?? "");
  const after = lines.slice(start + 1);
  const next = after.findIndex(line => line.trim() !== "" && indent(line) <= own);
  const closer = next === -1 ? undefined : after[next];
  const closes = closer !== undefined && indent(closer) === own && /^[)\]}]/.test(closer.trimStart());
  const body = next === -1 ? after : after.slice(0, closes ? next + 1 : next);
  return [lines[start] ?? "", ...body].join("\n").trimEnd();
};

const suitesOf = (parent: TestCase["parent"]): string[] => (parent.type === "suite" ? [...suitesOf(parent.parent), parent.name] : []);

const toNewTest = (file: string, lines: string[], test: TestCase): NewTest => {
  const line = test.location?.line ?? 1;
  return { file, line, describe: suitesOf(test.parent), name: test.name, source: sourceAt(lines, line - 1) };
};

interface Snapshot {
  rev: string;
  file: string;
}

const snapshotKey = ({ rev, file }: Snapshot) => `${rev}:${file}`;

const silent = () => new Writable({ write: (_chunk, _encoding, done) => done() });

// The tests in each file at each rev, from vitest's static collection: it reads the specs without running them.
const collect = async (cwd: string, snapshots: Snapshot[]): Promise<Map<string, NewTest[]>> => {
  const found = new Map<string, NewTest[]>();
  const unique = new Map(snapshots.map(snapshot => [snapshotKey(snapshot), snapshot]));
  if (unique.size === 0) { return found; }
  const dir = await mkdtemp(join(tmpdir(), "tf-specs-"));
  const written = new Map<string, { key: string; file: string; lines: string[] }>();
  try {
    for (const [key, { rev, file }] of unique) {
      const text = await git(cwd, "show", `${rev}:${file}`).catch(() => undefined);
      found.set(key, []);
      if (text === undefined) { continue; }
      const copy = join(dir, String(written.size), file);
      await mkdir(dirname(copy), { recursive: true });
      await writeFile(copy, text);
      written.set(copy, { key, file, lines: text.split("\n") });
    }
    const { createVitest } = await import("vitest/node");
    const nodeEnv = process.env.NODE_ENV;
    const vitest = await createVitest({ root: dir, config: false, watch: false }, { logLevel: "silent" }, { stdout: silent(), stderr: silent() });
    // createVitest sets NODE_ENV for its own Vite server; tf's process keeps its own.
    if (nodeEnv === undefined) { delete process.env.NODE_ENV; } else { process.env.NODE_ENV = nodeEnv; }
    try {
      const project = vitest.getRootProject();
      const modules = await vitest.parseSpecifications([...written.keys()].map(copy => project.createSpecification(copy)));
      for (const module of modules) {
        const snapshot = written.get(module.moduleId);
        if (snapshot) { found.set(snapshot.key, [...module.children.allTests()].map(test => toNewTest(snapshot.file, snapshot.lines, test))); }
      }
    } finally {
      await vitest.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return found;
};

const key = ({ describe, name }: NewTest) => JSON.stringify([...describe, name]);

// Only the top-level tests/; packages/*/tests belong to the src review.
const TESTS = ":(top)tests";

const changedSpecs = async (cwd: string, from: string, to: string) =>
  (await git(cwd, "diff", "--name-only", "--diff-filter=AMR", from, to, "--", TESTS))
    .split("\n")
    .filter(file => /\.test\.[cm]?[jt]sx?$/.test(file))
    .sort();

// For each [from, to], the tests in the spec files at `to` whose name the same file did not have at `from`.
const newTestsIn = async (cwd: string, ranges: [string, string][]): Promise<NewTest[][]> => {
  const changed: string[][] = [];
  for (const [from, to] of ranges) { changed.push(await changedSpecs(cwd, from, to)); }
  const parsed = await collect(
    cwd,
    ranges.flatMap(([from, to], index) => (changed[index] ?? []).flatMap(file => [{ rev: from, file }, { rev: to, file }])),
  );
  const at = (rev: string, file: string) => parsed.get(snapshotKey({ rev, file })) ?? [];
  return ranges.map(([from, to], index) =>
    (changed[index] ?? []).flatMap(file => {
      const known = new Set(at(from, file).map(key));
      return at(to, file).filter(test => !known.has(key(test)));
    }),
  );
};

export const newTests = async (cwd: string, from: string, to: string): Promise<NewTest[]> =>
  (await newTestsIn(cwd, [[from, to]]))[0] ?? [];

const fullKey = (test: NewTest) => JSON.stringify([test.file, ...test.describe, test.name]);

const pullRequestOf = (subject: string) => {
  const number = subject.match(/^Merge pull request #(?<n>\d+)/)?.groups?.n ?? subject.match(/\(#(?<n>\d+)\)$/)?.groups?.n;
  return number === undefined ? undefined : Number(number);
};

export interface TestGroup {
  // Undefined for the commits that did not come through a pull request.
  pullRequest: number | undefined;
  tests: NewTest[];
}

// newTests over the range, each credited to the first commit on main's first-parent line that added it.
export const testsByPullRequest = async (cwd: string, from: string, to: string): Promise<TestGroup[]> => {
  // biome-ignore lint/security/noSecrets: a git log format, not a secret
  const format = "--format=%H%x09%s";
  const log = await git(cwd, "log", "--first-parent", "--reverse", format, `${from}..${to}`);
  const commits = log
    .split("\n")
    .filter(Boolean)
    .map(line => {
      const [sha = "", subject = ""] = line.split("\t");
      return { sha, subject };
    });
  const [inRange = [], ...perCommit] = await newTestsIn(cwd, [[from, to], ...commits.map(({ sha }): [string, string] => [`${sha}^`, sha])]);
  const remaining = new Map(inRange.map(test => [fullKey(test), test]));
  const groups = new Map<number | undefined, NewTest[]>();
  const credit = (pullRequest: number | undefined, test: NewTest) => {
    groups.set(pullRequest, [...(groups.get(pullRequest) ?? []), test]);
    remaining.delete(fullKey(test));
  };
  for (const [index, { subject }] of commits.entries()) {
    const added = perCommit[index] ?? [];
    for (const test of added) {
      const kept = remaining.get(fullKey(test));
      if (kept) { credit(pullRequestOf(subject), kept); }
    }
  }
  for (const test of remaining.values()) { credit(undefined, test); }
  return [...groups].map(([pullRequest, tests]) => ({ pullRequest, tests }));
};

export type TestNode =
  | { kind: "group"; label: string; children: TestNode[] }
  | { kind: "test"; test: NewTest; index: number };

// Files, then describes to any depth, with the tests as leaves; each group sits where its first test does.
export const testTree = (tests: NewTest[], start = 0): TestNode[] => {
  const root: TestNode[] = [];
  const groups = new Map<string, TestNode[]>();
  const groupIn = (parent: TestNode[], path: string[]) => {
    const id = JSON.stringify(path);
    let children = groups.get(id);
    if (!children) {
      children = [];
      groups.set(id, children);
      parent.push({ kind: "group", label: path.at(-1) ?? "", children });
    }
    return children;
  };
  for (const [index, test] of tests.entries()) {
    let parent = groupIn(root, [test.file]);
    for (const [depth] of test.describe.entries()) { parent = groupIn(parent, [test.file, ...test.describe.slice(0, depth + 1)]); }
    parent.push({ kind: "test", test, index: start + index });
  }
  return root;
};
