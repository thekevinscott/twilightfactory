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

// thekevinbot/sample-repo is the sandbox tf runs on for QA (#1117); apply.sh resets it from this seed.
describe('The QA sample repo seed', () => {
  test('has a few fast specs and an AGENTS.md', () => {
    const specs = readdirSync(path('seed/tests')).filter(file => file.endsWith('.test.ts'));
    expect(specs.length).toBeGreaterThanOrEqual(2);
    expect(existsSync(path('seed/AGENTS.md'))).toBe(true);
  });

  test('tests.yml is dispatched with the kind tf passes, and names it in the run', () => {
    const tests = workflow('tests.yml');
    expect(tests.on.workflow_dispatch?.inputs?.kind?.options).toEqual(['plain', 'measured']);
    expect(tests['run-name']).toMatch(/\binputs\.kind\b/);
  });

  test("tests.yml reports in the shape the gate reads: a 'tests (n/m)' job with a vitest JSON artifact", () => {
    const jobs = Object.values(workflow('tests.yml').jobs);
    const shard = jobs.find(job => /^tests \(\d+\/\d+\)$/.test(job.name ?? ''));
    expect(shard).toBeDefined();
    const steps = shard?.steps ?? [];
    expect(steps.some(step => step.run?.includes('--outputFile.json=test-results/shard-1.json'))).toBe(true);
    expect(steps.some(step => step.uses?.startsWith('actions/upload-artifact') && step.with?.name === 'test-results-1')).toBe(true);
  });

  test('carries the "Main is green" gate and its rechecks', () => {
    expect(Object.values(workflow('main-is-green.yml').jobs).map(job => job.name)).toEqual(['Main is green']);
    expect(Object.keys(workflow('recheck-blocked.yml').on)).toContain('workflow_run');
    expect(Object.keys(workflow('recheck-run-ci.yml').on)).toEqual(['workflow_dispatch']);
  });

  test("seeds tf's labels", () => {
    const labels: { name: string }[] = JSON.parse(read('labels.json'));
    expect(labels.map(label => label.name).sort()).toEqual(['claim', 'complete', 'icebox', 'red', 'run-ci']);
  });

  test("apply.sh copies tf's own gate script, so the sample never runs a stale copy", () => {
    expect(read('apply.sh')).toContain('.github/scripts/main-is-green.mjs');
  });
});
