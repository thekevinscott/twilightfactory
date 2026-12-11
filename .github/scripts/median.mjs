// Reports the median spec time of a tests run from its vitest JSON reports (#268).
// Kevin's target: "Let's aim to get tests' median to under 1s." Not enforced until the suite gets there (#274).
// Usage: node .github/scripts/median.mjs <report.json>...
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TARGET_MS = 1000;

const median = values => {
  if (values.length === 0) {
    return;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

// The specs that start tf, apart from the sub-100ms unit tests that make up much of the rest. They fill the folders
// for tf's own behaviour (#2626); guardrails, agent-briefs, test-runs and docs hold mostly units and builds.
const TF_FOLDERS = ['agent-lifecycle', 'merging', 'oversight', 'reliability'];
const launchesTf = file => TF_FOLDERS.some(folder => file.includes(`/tests/specs/${folder}/`));

export const medians = reports => {
  const results = reports.flatMap(shard =>
    shard.testResults.flatMap(file =>
      file.assertionResults
        .filter(result => typeof result.duration === 'number' && result.status !== 'skipped' && result.status !== 'pending')
        .map(result => ({ file: file.name, duration: result.duration })),
    ),
  );
  const tf = results.filter(result => launchesTf(result.file));
  return {
    all: { count: results.length, median: median(results.map(result => result.duration)) },
    tf: { count: tf.length, median: median(tf.map(result => result.duration)) },
  };
};

const line = (name, { count, median: ms }) => {
  if (ms === undefined) {
    return `${name}: no tests`;
  }
  const verdict = ms < TARGET_MS ? 'met' : `${Math.round(ms - TARGET_MS)}ms over`;
  return `${name}: median ${Math.round(ms)}ms over ${count} tests, target under ${TARGET_MS}ms: ${verdict}`;
};

export const report = result => [line('all specs', result.all), line('specs that start tf', result.tf)];

const main = () => {
  const files = process.argv.slice(2);
  const lines = report(medians(files.map(file => JSON.parse(readFileSync(file, 'utf8')))));
  for (const text of lines) {
    console.log(text);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['## Spec time (#268)', '', ...lines.map(text => `- ${text}`), ''].join('\n'));
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
