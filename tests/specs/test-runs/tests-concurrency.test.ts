/**
 * How a new tests run treats one already running on the same branch (#1780).
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');

const { concurrency } = parse(read('.github/workflows/tests.yml'));

// Evaluates the one expression shape a workflow uses here: a literal, or `github.ref` compared to a string.
const cancels = (ref: string): boolean => {
  const value = concurrency['cancel-in-progress'];
  if (typeof value === 'boolean') {
    return value;
  }
  const match = /^\$\{\{\s*github\.ref\s*(?<op>==|!=)\s*'(?<other>[^']*)'\s*\}\}$/.exec(String(value).trim());
  if (!match?.groups) {
    throw new Error(`Unrecognised cancel-in-progress: ${value}`);
  }
  const { op, other } = match.groups;
  return op === '==' ? ref === other : ref !== other;
};

/** A new push to a branch makes its old run useless, so the old one stops and frees a runner. */
test.skip('A tests run on a pull request branch cancels the in-progress run for that branch', () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not a JS template.
  expect(concurrency.group).toBe('tests-${{ github.ref }}');
  expect(cancels('refs/heads/issue-1773')).toBe(true);
});

/** Every head of main gets its own run, since tf tests each one; a newer push must not cancel an older run. */
test.skip('A tests run on main never cancels the in-progress run on main', () => {
  expect(cancels('refs/heads/main')).toBe(false);
});
