import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { newTests, type TestNode, testTree } from '../../../packages/twilight-factory/src/new-tests.ts';

type Files = Record<string, string>;

// Commits `before`, then `after` on top, and returns both shas.
const repo = (before: Files, after: Files) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-new-tests-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (files: Files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'commit');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'tf');
  git('config', 'user.email', 'tf@example.com');
  return { dir, from: commit(before), to: commit(after) };
};

const outline = (nodes: TestNode[], depth = 0): string[] =>
  nodes.flatMap(node =>
    node.kind === 'group'
      ? [`${'  '.repeat(depth)}${node.label}`, ...outline(node.children, depth + 1)]
      : [`${'  '.repeat(depth)}- ${node.test.name}`],
  );

const treeOf = async (before: Files, after: Files) => {
  const { dir, from, to } = repo(before, after);
  const tests = await newTests(dir, from, to);
  return { tests, outline: outline(testTree(tests)) };
};

const spec = (body: string) => `import { describe, expect, it, test } from 'vitest';\n\n${body}\n`;

test('Describes nested three deep nest under the file, one level each', async () => {
  const { tests, outline: tree } = await treeOf({}, {
    'tests/specs/deep.test.ts': spec(`
describe('One', () => {
  describe('Two', () => {
    describe('Three', () => {
      it('is deep', () => { expect(3).toBe(3); });
    });
  });
});`),
  });
  expect(tree).toEqual(['tests/specs/deep.test.ts', '  One', '    Two', '      Three', '        - is deep']);
  expect(tests[0]).toMatchObject({ file: 'tests/specs/deep.test.ts', describe: ['One', 'Two', 'Three'], name: 'is deep', line: 7 });
});

test('Top-level tests sit directly under the file, in source order with the describes', async () => {
  const { outline: tree } = await treeOf({}, {
    'tests/specs/mixed.test.ts': spec(`
test('comes first', () => { expect(1).toBe(1); });
describe('Group', () => {
  it('is inside', () => { expect(2).toBe(2); });
});
test('comes last', () => { expect(3).toBe(3); });`),
  });
  expect(tree).toEqual(['tests/specs/mixed.test.ts', '  - comes first', '  Group', '    - is inside', '  - comes last']);
});

test('Each spec file is its own group, in a stable order', async () => {
  const body = spec(`describe('Shared', () => {\n  it('works', () => { expect(1).toBe(1); });\n});`);
  const { outline: tree } = await treeOf({}, { 'tests/specs/b.test.ts': body, 'tests/specs/a.test.ts': body });
  expect(tree).toEqual([
    'tests/specs/a.test.ts',
    '  Shared',
    '    - works',
    'tests/specs/b.test.ts',
    '  Shared',
    '    - works',
  ]);
});

test('A new test in an old describe shows under its header, without its old siblings', async () => {
  const old = `describe('Parsing', () => {
  it('reads a number', () => { expect(1).toBe(1); });
  it('rejects junk', () => { expect(2).toBe(2); });
`;
  const { outline: tree } = await treeOf(
    { 'tests/specs/parse.test.ts': spec(`${old}});`) },
    { 'tests/specs/parse.test.ts': spec(`${old}  it('reads a float', () => { expect(3).toBe(3); });\n});`) },
  );
  expect(tree).toEqual(['tests/specs/parse.test.ts', '  Parsing', '    - reads a float']);
});

test('The same title under two describes is two tests, and new under a new describe', async () => {
  const a = `describe('A', () => {\n  it('works', () => { expect(1).toBe(1); });\n});\n`;
  const b = `describe('B', () => {\n  it('works', () => { expect(2).toBe(2); });\n});\n`;
  const fresh = await treeOf({}, { 'tests/specs/same.test.ts': spec(a + b) });
  expect(fresh.tests).toHaveLength(2);
  expect(fresh.outline).toEqual(['tests/specs/same.test.ts', '  A', '    - works', '  B', '    - works']);
  const added = await treeOf({ 'tests/specs/same.test.ts': spec(a) }, { 'tests/specs/same.test.ts': spec(a + b) });
  expect(added.outline).toEqual(['tests/specs/same.test.ts', '  B', '    - works']);
});

test('Modifiers on it, test and describe count under their base name and nest', async () => {
  const { outline: tree } = await treeOf({}, {
    'tests/specs/modifiers.test.ts': spec(`
it.only('runs only', () => { expect(1).toBe(1); });
it.skip('is skipped', () => { expect(2).toBe(2); });
test.each([1, 2])('each %i', n => { expect(n).toBeGreaterThan(0); });
test.for([1, 2])('for %i', n => { expect(n).toBeGreaterThan(0); });
describe.each([1])('described %i', () => {
  it('runs per row', () => { expect(3).toBe(3); });
});
describe.skip('Skipped group', () => {
  test('waits', () => { expect(4).toBe(4); });
});`),
  });
  expect(tree).toEqual([
    'tests/specs/modifiers.test.ts',
    '  - runs only',
    '  - is skipped',
    '  - each %i',
    '  - for %i',
    '  described %i',
    '    - runs per row',
    '  Skipped group',
    '    - waits',
  ]);
});

test('A changed spec file with no new tests has no group', async () => {
  const body = spec(`test('stays', () => { expect(1).toBe(1); });`);
  const { tests, outline: tree } = await treeOf(
    { 'tests/specs/quiet.test.ts': body, 'tests/specs/loud.test.ts': spec('') },
    {
      'tests/specs/quiet.test.ts': `// touched\n${body}`,
      'tests/specs/loud.test.ts': spec(`test('arrives', () => { expect(2).toBe(2); });`),
    },
  );
  expect(tests.map(({ name }) => name)).toEqual(['arrives']);
  expect(tree).toEqual(['tests/specs/loud.test.ts', '  - arrives']);
});

test('Spec files anywhere under the top-level tests/ count, and packages/*/tests do not', async () => {
  const body = spec(`test('is new', () => { expect(1).toBe(1); });`);
  const { outline: tree } = await treeOf({}, {
    'tests/specs/a.test.ts': body,
    'tests/e2e/flow.test.ts': body,
    'packages/x/tests/unit.test.ts': body,
  });
  expect(tree).toEqual(['tests/e2e/flow.test.ts', '  - is new', 'tests/specs/a.test.ts', '  - is new']);
});
