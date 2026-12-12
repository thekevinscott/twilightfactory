/**
 * Lint stops GitHub calls outside packages/gh, so every read and write goes through gh's events and its shared rate limit (#1379, #1397). Each spec lints a probe file at a real path, so biome.jsonc's includes apply as they do to real code.
 */
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

interface Diagnostic {
  category: string;
  message: string;
}

// Lints one probe file at a path in the repo, so biome.jsonc's includes apply to it as to real code.
const lint = (path: string, source: string): Diagnostic[] => {
  writeFileSync(`${root}${path}`, source);
  try {
    let out: string;
    try {
      out = execFileSync('node_modules/.bin/biome', ['lint', '--reporter=json', '--max-diagnostics=none', path], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (error) {
      out = (error as { stdout: string }).stdout;
    }
    return (JSON.parse(out) as { diagnostics: Diagnostic[] }).diagnostics;
  } finally {
    rmSync(`${root}${path}`, { force: true });
  }
};

const probe = (dir: string) => `${dir}/github-calls-probe-${process.pid}.ts`;
const tf = probe('packages/twilight-factory/src');
const ghPackage = probe('packages/gh/src');

const octokitImport = 'import { Octokit } from "@octokit/rest";\nexport const github = new Octokit();\n';
const restCall = 'export const read = async (github: { rest: { issues: { get: (p: object) => Promise<unknown> } } }) => github.rest.issues.get({});\n';
const ghCli = 'import { execFile } from "node:child_process";\nexport const read = () => execFile("gh", ["api", "repos/a/b/issues"]);\n';

const categories = (diagnostics: Diagnostic[]) => diagnostics.map(({ category }) => category);
const pointsTo1379 = (diagnostics: Diagnostic[]) => diagnostics.some(({ message }) => message.includes('#1379'));

/** Importing Octokit anywhere else is the first step to a raw call. */
test.skip('Lint refuses an @octokit import outside packages/gh', () => {
  expect(categories(lint(tf, octokitImport))).toContain('lint/style/noRestrictedImports');
});

/** packages/gh is the one place that talks to GitHub. */
test.skip('Lint allows an @octokit import inside packages/gh', () => {
  expect(categories(lint(ghPackage, octokitImport))).not.toContain('lint/style/noRestrictedImports');
});

/** A raw call through a passed-in client is caught too, and the message points to #1379. */
test.skip('Lint refuses a raw Octokit call outside packages/gh', () => {
  expect(pointsTo1379(lint(tf, restCall))).toBe(true);
});

/** Shelling out to `gh api` would bypass packages/gh as well. */
test.skip('Lint refuses shelling out to the gh CLI outside packages/gh', () => {
  expect(pointsTo1379(lint(tf, ghCli))).toBe(true);
});

/** The Grit rule must not flag gh's own calls. */
test.skip('Lint allows a raw Octokit call inside packages/gh', () => {
  expect(pointsTo1379(lint(ghPackage, restCall))).toBe(false);
});
