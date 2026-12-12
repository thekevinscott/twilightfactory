/**
 * The seed for thekevinbot/sample-repo, the sandbox repository tf runs on for QA. `apply.sh` resets the sandbox from this seed (#1117).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

interface Step {
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
}
interface Job {
  name?: string;
  steps: Step[];
}
interface Workflow {
  'run-name'?: string;
  on: Record<string, { inputs?: Record<string, { options?: string[] }> } | null>;
  jobs: Record<string, Job>;
}

const SAMPLE = '../../../agents/qa/sample-repo';
const path = (file: string) => new URL(`${SAMPLE}/${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');
const workflow = (name: string): Workflow => parse(read(`seed/.github/workflows/${name}`));

/** The seed must look to tf like a real tf repository, small enough that a QA run is fast. */
describe.skip('The QA sample repo seed', () => {
  /** A few specs give the train something to run, and AGENTS.md gives agents rules to follow. */
  test('has a few fast specs and an AGENTS.md', () => {
    const specs = readdirSync(path('seed/tests')).filter(file => file.endsWith('.test.ts'));
    expect(specs.length).toBeGreaterThanOrEqual(2);
    expect(existsSync(path('seed/AGENTS.md'))).toBe(true);
  });

  /** tf dispatches tests.yml with a plain or measured kind, and reads the kind back from the run name. */
  test('tests.yml is dispatched with the kind tf passes, and names it in the run', () => {
    const tests = workflow('tests.yml');
    expect(tests.on.workflow_dispatch?.inputs?.kind?.options).toEqual(['plain', 'measured']);
    expect(tests['run-name']).toMatch(/\binputs\.kind\b/);
  });

  /** tf reads results from the shard job's name and its vitest JSON artifact, so the sample must report in the same shape. */
  test("tests.yml reports in tf's shape: a 'tests (n/m)' job with a vitest JSON artifact", () => {
    const jobs = Object.values(workflow('tests.yml').jobs);
    const shard = jobs.find(job => /^tests \(\d+\/\d+\)$/.test(job.name ?? ''));
    expect(shard).toBeDefined();
    const steps = shard?.steps ?? [];
    expect(steps.some(step => step.run?.includes('--outputFile.json=test-results/shard-1.json'))).toBe(true);
    expect(steps.some(step => step.uses?.startsWith('actions/upload-artifact') && step.with?.name === 'test-results-1')).toBe(true);
  });

  /** The gate was removed in favour of trains (#1808), so the sandbox must not keep it. */
  test('carries no "Main is green" gate or its rechecks (#1808)', () => {
    for (const file of ['main-is-green.yml', 'recheck-blocked.yml', 'recheck-run-ci.yml']) {
      expect(existsSync(path(`seed/.github/workflows/${file}`))).toBe(false);
    }
  });

  /** The labels tf reads and writes must exist before it can use them. */
  test("seeds tf's labels", () => {
    const labels: { name: string }[] = JSON.parse(read('labels.json'));
    expect(labels.map(label => label.name).sort()).toEqual(['claim', 'icebox', 'red']);
  });
});
