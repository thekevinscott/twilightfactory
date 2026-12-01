import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ts from "typescript";

export interface NewTest {
  file: string;
  line: number;
  describe: string[];
  name: string;
  source: string;
}

const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;

const TEST_CALLS = new Set(["it", "test"]);

// `it.only(...)`, `test.each(...)(...)` and the like count under their base name.
const baseName = (callee: ts.Expression): string | undefined => {
  if (ts.isIdentifier(callee)) { return callee.text; }
  if (ts.isPropertyAccessExpression(callee)) { return baseName(callee.expression); }
  if (ts.isCallExpression(callee)) { return baseName(callee.expression); }
};

const title = (call: ts.CallExpression): string | undefined => {
  const [first] = call.arguments;
  return first && ts.isStringLiteralLike(first) ? first.text : undefined;
};

const testAt = (file: string, source: ts.SourceFile, call: ts.CallExpression, describe: string[], name: string): NewTest => ({
  file,
  line: source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1,
  describe,
  name,
  source: (ts.isExpressionStatement(call.parent) ? call.parent : call).getText(source),
});

const testsIn = (file: string, text: string): NewTest[] => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: NewTest[] = [];
  const visit = (node: ts.Node, path: string[]) => {
    const kind = ts.isCallExpression(node) ? baseName(node.expression) : undefined;
    const name = ts.isCallExpression(node) ? title(node) : undefined;
    if (!(kind && name !== undefined && ts.isCallExpression(node))) {
      ts.forEachChild(node, child => visit(child, path));
    } else if (kind === "describe") {
      for (const child of node.arguments) { visit(child, [...path, name]); }
    } else if (TEST_CALLS.has(kind)) {
      found.push(testAt(file, source, node, path, name));
    } else {
      ts.forEachChild(node, child => visit(child, path));
    }
  };
  visit(source, []);
  return found;
};

const key = ({ describe, name }: NewTest) => JSON.stringify([...describe, name]);

// Only the top-level tests/; packages/*/tests belong to the src review.
const TESTS = ":(top)tests";

// Tests in the spec files at `to` whose name the same file did not have at `from`.
export const newTests = async (cwd: string, from: string, to: string): Promise<NewTest[]> => {
  const changed = (await git(cwd, "diff", "--name-only", "--diff-filter=AMR", from, to, "--", TESTS))
    .split("\n")
    .filter(file => /\.test\.[cm]?[jt]sx?$/.test(file))
    .sort();
  const all: NewTest[] = [];
  for (const file of changed) {
    const before = await git(cwd, "show", `${from}:${file}`).catch(() => "");
    const known = new Set(testsIn(file, before).map(key));
    all.push(...testsIn(file, await git(cwd, "show", `${to}:${file}`)).filter(test => !known.has(key(test))));
  }
  return all;
};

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
  const remaining = new Map((await newTests(cwd, from, to)).map(test => [fullKey(test), test]));
  // biome-ignore lint/security/noSecrets: a git log format, not a secret
  const format = "--format=%H%x09%s";
  const log = await git(cwd, "log", "--first-parent", "--reverse", format, `${from}..${to}`);
  const commits = log.split("\n").filter(Boolean);
  const groups = new Map<number | undefined, NewTest[]>();
  const credit = (pullRequest: number | undefined, test: NewTest) => {
    groups.set(pullRequest, [...(groups.get(pullRequest) ?? []), test]);
    remaining.delete(fullKey(test));
  };
  for (const line of commits) {
    const [sha = "", subject = ""] = line.split("\t");
    const added = await newTests(cwd, `${sha}^`, sha);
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
