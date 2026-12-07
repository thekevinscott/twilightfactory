import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

// #1393: user commands write to GitHub through packages/gh's functions, so gh owns pacing, queues and caching.
const SRC = path.resolve(import.meta.dirname, '../../../packages/twilight-factory/src');
const COMMANDS = ['claim.ts', 'close.ts', 'mark-reviewed.ts'];

test.each(COMMANDS)('%s calls GitHub only through packages/gh', file => {
  const source = readFileSync(path.join(SRC, file), 'utf8');
  expect(source.match(/\.(?:rest\.\w+\.\w+|graphql|paginate|request)\(/g) ?? []).toEqual([]);
});
