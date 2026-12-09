// Sums Biome's cognitive complexity over tf's non-test code, the refactor agent's measure (#281).
// Kevin: measure "a more AST-based measure of complexity", not lines or file count.
// Usage: node .github/scripts/complexity.mjs [pathspec...]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const RULE = 'lint/complexity/noExcessiveCognitiveComplexity';
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const NOT_SOURCE = [/(?:^|\/)tests?\//, /\.test\.[^/]+$/, /(?:^|\/)dist\//, /(?:^|\/)mod-types\//, /(?:^|\/)mod\/vendor\//, /^agents\/qa\/sample-repo\//];

export const isSource = path => CODE.test(path) && NOT_SOURCE.every(pattern => !pattern.test(path));

export const scores = json =>
  json.diagnostics
    .filter(diagnostic => diagnostic.category === RULE)
    .map(diagnostic => ({
      path: diagnostic.location.path,
      line: diagnostic.location.start.line,
      score: Number(/complexity of (?<score>\d+)/.exec(diagnostic.message)?.groups?.score),
    }));

export const report = list => {
  const total = list.reduce((sum, { score }) => sum + score, 0);
  const sorted = [...list].sort((a, b) => b.score - a.score);
  return [`total ${total} over ${list.length} functions`, ...sorted.map(({ path, line, score }) => `${score} ${path}:${line}`)];
};

// A threshold of 1 makes Biome report every function that branches at all; the rest score 1 and add nothing to cut.
const CONFIG = {
  linter: {
    enabled: true,
    rules: { preset: 'none', complexity: { noExcessiveCognitiveComplexity: { level: 'error', options: { maxAllowedComplexity: 1 } } } },
  },
};

const main = () => {
  const files = spawnSync('git', ['ls-files', '--', ...process.argv.slice(2)], { encoding: 'utf8' })
    .stdout.split('\n')
    .filter(isSource);
  const dir = mkdtempSync(join(tmpdir(), 'complexity-'));
  writeFileSync(join(dir, 'biome.json'), JSON.stringify(CONFIG));
  const biome = spawnSync('node_modules/.bin/biome', ['lint', '--config-path', dir, '--reporter=json', '--max-diagnostics=none', ...files], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const lines = report(scores(JSON.parse(biome.stdout)));
  for (const text of lines) {
    console.log(text);
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
