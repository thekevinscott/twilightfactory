// Writes each spec file's duration from a tests run's shard reports, so the next run packs shards by time (#1590).
// Usage: node .github/scripts/test-durations.mjs <out.json> <report.json>...
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DURATIONS_FILE = '.cache/test-durations/durations.json';

export const durations = (reports, root) =>
  Object.fromEntries(
    reports.flatMap(shard => shard.testResults.map(file => [relative(root, file.name), Math.max(0, file.endTime - file.startTime)])),
  );

// Longest first into the least loaded shard. Ties break by name and shard index, so every shard computes the same packing.
export const pack = (files, times, count) => {
  const known = files.map(file => times[file]).filter(time => typeof time === 'number');
  const mean = known.length === 0 ? 1 : known.reduce((sum, time) => sum + time, 0) / known.length;
  const cost = file => (typeof times[file] === 'number' ? times[file] : mean);
  const shards = Array.from({ length: count }, () => ({ files: [], total: 0 }));
  const sorted = [...files].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b, 'en'));
  for (const file of sorted) {
    const lightest = shards.reduce((min, shard) => (shard.total < min.total ? shard : min));
    lightest.files.push(file);
    lightest.total += cost(file);
  }
  return shards.map(shard => shard.files);
};

const main = () => {
  const [out, ...files] = process.argv.slice(2);
  const map = durations(
    files.map(file => JSON.parse(readFileSync(file, 'utf8'))),
    process.cwd(),
  );
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(map, null, 2)}\n`);
  console.log(`${Object.keys(map).length} spec durations written to ${out}`);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) { main(); }
