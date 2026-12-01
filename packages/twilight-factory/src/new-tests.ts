import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ts from "typescript";

export interface NewTest {
  file: string;
  line: number;
  // The describe path and the test's own title, joined with " › ".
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

const testAt = (file: string, source: ts.SourceFile, call: ts.CallExpression, name: string): NewTest => ({
  file,
  line: source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1,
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
      found.push(testAt(file, source, node, [...path, name].join(" › ")));
    } else {
      ts.forEachChild(node, child => visit(child, path));
    }
  };
  visit(source, []);
  return found;
};

const SPECS = "tests/specs";

// Tests in the spec files at `to` whose name the same file did not have at `from`.
export const newTests = async (cwd: string, from: string, to: string): Promise<NewTest[]> => {
  const changed = (await git(cwd, "diff", "--name-only", "--diff-filter=AMR", from, to, "--", SPECS))
    .split("\n")
    .filter(file => /\.test\.[cm]?[jt]sx?$/.test(file))
    .sort();
  const all: NewTest[] = [];
  for (const file of changed) {
    const before = await git(cwd, "show", `${from}:${file}`).catch(() => "");
    const known = new Set(testsIn(file, before).map(({ name }) => name));
    all.push(...testsIn(file, await git(cwd, "show", `${to}:${file}`)).filter(({ name }) => !known.has(name)));
  }
  return all;
};
