/**
 * How pr-tests.yml runs the specs `tf test` names. A spec under tests/budget runs only with SUITE=budget, so before
 * #2386 `tf test tests/budget/memory.test.ts` found no tests at all.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

const root = new URL('../../../../', import.meta.url);

// Runs the select step as pr-tests.yml does for a `tf test` dispatch, and returns the jobs it plans for the named specs.
const named = (args: string[]) => {
  const output = join(mkdtempSync(join(tmpdir(), 'named-budget-')), 'output');
  execFileSync('node', ['.github/scripts/pr-tests.mjs'], {
    cwd: root,
    env: { ...process.env, ARGS: JSON.stringify(args), GITHUB_OUTPUT: output },
    stdio: 'pipe',
  });
  const line = readFileSync(output, 'utf8')
    .split('\n')
    .find(entry => entry.startsWith('named='));
  return line === undefined ? undefined : JSON.parse(line.slice('named='.length)).include;
};

interface Job {
  needs?: string | string[];
  strategy?: { matrix?: string };
  steps: { env?: Record<string, string> }[];
}

/** `tf test` with a budget spec runs it with SUITE=budget on a runner of its own, like the train's budget step (#2386). */
describe.skip('Named budget specs', () => {
  /** The budget spec gets a job with SUITE=budget, so vitest finds it and reports its own result. */
  test('a budget spec runs in a budget job of its own', () => {
    expect(named(['tests/budget/memory.test.ts'])).toEqual([{ name: 'budget', args: JSON.stringify(['tests/budget/memory.test.ts']), suite: 'budget' }]);
  });

  /** Other specs keep the plain job, and a budget spec named with them still gets its own runner. */
  test('a budget spec named with other specs splits from them', () => {
    expect(named(['tests/specs/gh/gh.test.ts', 'tests/budget/memory.test.ts', '-t', 'memory'])).toEqual([
      { name: 'specs', args: JSON.stringify(['tests/specs/gh/gh.test.ts', '-t', 'memory']), suite: '' },
      { name: 'budget', args: JSON.stringify(['tests/budget/memory.test.ts', '-t', 'memory']), suite: 'budget' },
    ]);
  });

  /** A name filter alone runs in the plain job, as before. */
  test('a name filter alone runs in the plain job', () => {
    expect(named(['-t', 'It shows help'])).toEqual([{ name: 'specs', args: JSON.stringify(['-t', 'It shows help']), suite: '' }]);
  });

  /** The workflow runs each planned job with its suite, so the budget job really sets SUITE=budget. */
  test('the named job takes its args and suite from the plan', () => {
    const job: Job = parse(readFileSync(new URL('.github/workflows/pr-tests.yml', root), 'utf8')).jobs.named;
    expect(job.needs).toBe('select');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not a JS template.
    expect(job.strategy?.matrix).toBe('${{ fromJSON(needs.select.outputs.named) }}');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression, not a JS template.
    expect(job.steps.find(step => step.env?.SUITE !== undefined)?.env).toEqual({ ARGS: '${{ matrix.args }}', SUITE: '${{ matrix.suite }}' });
  });
});
