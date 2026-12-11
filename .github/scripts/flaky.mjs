// Finds the flaky specs in n runs of the suite at one commit: those that passed on some runs and failed on others (#1682).
// Usage: node .github/scripts/flaky.mjs <report.json>...
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// The path from the repo root, whatever the checkout's absolute path.
const relative = name => name.replace(/^.*?\/(?=(?<root>tests|packages)\/)/, '');

// Each counted result in every report, one per spec per run; skipped and todo specs don't count.
const results = reports =>
  reports.flatMap(shard =>
    shard.testResults.flatMap(file =>
      file.assertionResults.filter(result => result.status === 'passed' || result.status === 'failed').map(result => ({ file: file.name, result })),
    ),
  );

const firstLines = messages => (messages ?? []).map(message => message.split('\n', 1).at(0));

export const flakes = reports => {
  const specs = new Map();
  for (const { file, result } of results(reports)) {
    const key = `${file}\0${result.fullName}`;
    const spec = specs.get(key) ?? { file: relative(file), name: result.fullName, passed: 0, failed: 0, failures: [] };
    spec[result.status] += 1;
    spec.failures = [...new Set([...spec.failures, ...firstLines(result.failureMessages)])];
    specs.set(key, spec);
  }
  return [...specs.values()]
    .filter(spec => spec.passed > 0 && spec.failed > 0)
    .sort((a, b) => b.failed - a.failed || a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
};

export const report = found =>
  found.length === 0
    ? ['no flaky specs']
    : found.flatMap(spec => [
        `${spec.file} > ${spec.name}: passed ${spec.passed}, failed ${spec.failed} of ${spec.passed + spec.failed} runs`,
        ...spec.failures.map(failure => `  - ${failure}`),
      ]);

const main = () => {
  const lines = report(flakes(process.argv.slice(2).map(file => JSON.parse(readFileSync(file, 'utf8')))));
  for (const text of lines) {
    console.log(text);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['## Flaky specs (#1682)', '', '```', ...lines, '```', ''].join('\n'));
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
