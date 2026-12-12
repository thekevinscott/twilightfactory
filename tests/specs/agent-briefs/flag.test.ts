/** A flag is a review file, `.tf/review/{hash}/comment.toml`, never an inline marker (#1445, #1454). */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { parse } = createRequire(`${root}packages/twilight-factory/package.json`)('smol-toml') as typeof import('smol-toml');

const fields = ['target', 'commit', 'file', 'line', 'column', 'level', 'comment', 'source', 'created'];

/** Both docs that agents read describe the review file's fields and levels, so every agent writes flags the same way. */
test.skip.each(['AGENTS.md', 'packages/twilight-factory/docs/context.md'])('%s documents flags as review files', file => {
  const text = readFileSync(`${root}${file}`, 'utf8');
  expect(text).toContain('.tf/review/{hash}/comment.toml');
  for (const field of fields) {
    expect(text).toContain(`\`${field}\``);
  }
  for (const level of [0, 1, 2, 3, 4]) {
    expect(text).toContain(`\`level = ${level}\``);
  }
  expect(text).toContain('[reviewed]');
  expect(text).not.toContain('<FLAG:');
});

const reviewDir = `${root}.tf/review`;
const reviews = existsSync(reviewDir) ? readdirSync(reviewDir) : [];

/** Guards the per-file check below, which would pass on an empty folder. */
test.skip('this repository has review files', () => {
  expect(reviews.length).toBeGreaterThan(0);
});

const positive = (value: unknown) => Number.isInteger(value) && (value as number) > 0;

const problems = (review: Record<string, unknown>): string[] => {
  const reviewed = review.reviewed as Record<string, unknown> | undefined;
  return [
    typeof review.target === 'string' || 'target is not a string',
    /^[0-9a-f]{7,40}$/.test(String(review.commit)) || 'commit is not a commit hash',
    typeof review.comment === 'string' || 'comment is not a string',
    (typeof review.source === 'string' && review.source !== '') || 'source is not a string',
    review.created instanceof Date || 'created is not a date',
    [0, 1, 2, 3, 4].includes(review.level as number) || 'level is not 0 to 4',
    review.target !== 'file' || typeof review.file === 'string' || 'a file target has no file',
    !('line' in review) || positive(review.line) || 'line is not a positive integer',
    !('column' in review) || positive(review.column) || 'column is not a positive integer',
    !reviewed || typeof reviewed.by === 'string' || 'reviewed.by is not a string',
    !reviewed || reviewed.on instanceof Date || 'reviewed.on is not a date',
  ].filter((result): result is string => typeof result === 'string');
};

/** Each committed review file has well-typed fields, so tools that search and mark them reviewed can trust their shape. */
test.skip.each(reviews)('.tf/review/%s/comment.toml has the flag fields', hash => {
  const review = parse(readFileSync(`${reviewDir}/${hash}/comment.toml`, 'utf8')) as Record<string, unknown>;
  expect(problems(review)).toEqual([]);
});
