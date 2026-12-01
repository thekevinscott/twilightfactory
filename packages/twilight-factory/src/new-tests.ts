import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ts from "typescript";

export interface NewTest {
  file: string;
  line: number;
  describe: string[];
  name: string;
  summary: string;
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

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const firstAssertion = (body: ts.Node, source: ts.SourceFile): string | undefined => {
  let found: string | undefined;
  const visit = (node: ts.Node) => {
    if (found !== undefined) { return; }
    if (ts.isExpressionStatement(node) && /\bexpect\w*\b/.test(node.getText(source))) {
      found = oneLine(node.getText(source)).replace(/^await /, "").replace(/;$/, "");
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
};

const testAt = (file: string, source: ts.SourceFile, call: ts.CallExpression, describe: string[], name: string): NewTest => ({
  file,
  line: source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1,
  describe,
  name,
  summary: firstAssertion(call, source) ?? "no assertion",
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

export type TestNode =
  | { kind: "group"; label: string; children: TestNode[] }
  | { kind: "test"; test: NewTest; index: number };

// Files, then describes to any depth, with the tests as leaves; each group sits where its first test does.
export const testTree = (tests: NewTest[]): TestNode[] => {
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
    parent.push({ kind: "test", test, index });
  }
  return root;
};
