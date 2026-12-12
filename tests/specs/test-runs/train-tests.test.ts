/**
 * The train-tests workflow runs the suite only on train pull requests and reports the one required "Train tests" check. Feeder pull requests run nothing, since the train tests them in a batch (#1798, #1800). A train run takes one runner job (#2359).
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

interface Step {
  run?: string;
  env?: Record<string, string>;
}
interface Job {
  name?: string;
  if?: string;
  uses?: string;
  needs?: string | string[];
  steps?: Step[];
}
interface Workflow {
  on: Record<string, { branches?: string[] } | null>;
  jobs: Record<string, Job>;
}

const path = (file: string) => new URL(`../../../${file}`, import.meta.url);
const workflow = (file: string): Workflow =>
  existsSync(path(`.github/workflows/${file}`)) ? parse(readFileSync(path(`.github/workflows/${file}`), 'utf8')) : { on: {}, jobs: {} };

// Evaluates the expression shapes a train workflow uses: strings, github.head_ref and github.event_name,
// == and !=, startsWith(), always(), && and ||, and parentheses. Anything else throws.
type Value = string | boolean;
const evaluate = (expression: string, context: { headRef: string; event: string }): Value => {
  const tokens =
    expression
      .trim()
      .replace(/^\$\{\{(?<body>[\s\S]*)\}\}$/, '$<body>')
      .match(/'[^']*'|&&|\|\||==|!=|[(),]|[\w.]+|\S/g) ?? [];
  let at = 0;
  const next = () => {
    at += 1;
    return tokens[at - 1];
  };
  const take = (token: string) => {
    if (next() !== token) {
      throw new Error(`Expected ${token} in ${expression}`);
    }
  };
  const primary = (): Value => {
    const token = next();
    if (token === '(') {
      const value = or();
      take(')');
      return value;
    }
    if (token?.startsWith("'")) {
      return token.slice(1, -1);
    }
    if (token === 'github.head_ref') {
      return context.headRef;
    }
    if (token === 'github.event_name') {
      return context.event;
    }
    if (token === 'always') {
      take('(');
      take(')');
      return true;
    }
    if (token === 'startsWith') {
      take('(');
      const value = String(or());
      take(',');
      const prefix = String(or());
      take(')');
      return value.startsWith(prefix);
    }
    throw new Error(`Unrecognised ${token} in ${expression}`);
  };
  const compare = (): Value => {
    const left = primary();
    const op = tokens[at];
    if (op === '==' || op === '!=') {
      at += 1;
      const right = primary();
      return op === '==' ? left === right : left !== right;
    }
    return left;
  };
  const and = (): Value => {
    let value = compare();
    while (tokens[at] === '&&') {
      at += 1;
      const right = compare();
      value = value ? right : value;
    }
    return value;
  };
  const or = (): Value => {
    let value = and();
    while (tokens[at] === '||') {
      at += 1;
      const right = and();
      value = value ? value : right;
    }
    return value;
  };
  const value = or();
  if (at !== tokens.length) {
    throw new Error(`Unrecognised ${tokens[at]} in ${expression}`);
  }
  return value;
};

const pr = (headRef: string) => ({ headRef, event: 'pull_request' });
const train = () => workflow('train-tests.yml');
const nameOf = ([id, job]: [string, Job], headRef: string) => (job.name?.includes('${{') ? String(evaluate(job.name, pr(headRef))) : (job.name ?? id));
const trainJob = () => Object.entries(train().jobs).find(entry => nameOf(entry, 'train') === 'Train tests')?.[1] ?? {};
const callIf = () => trainJob().if ?? "''";
const runs = (job: Job) => (job.steps ?? []).filter(step => step.run?.includes('tests/docker/run.sh'));
const suiteCommand = (job: Job) => runs(job).find(step => step.env?.SUITE === undefined)?.run;
// A reused workflow starts one runner job for each job it holds.
const jobsStarted = (headRef: string) =>
  Object.values(train().jobs)
    .filter(job => job.if === undefined || evaluate(job.if, pr(headRef)) === true)
    .reduce((count, job) => count + (job.uses ? Object.keys(workflow(job.uses.replace('./.github/workflows/', '')).jobs).length : 1), 0);

/** GitHub runs this workflow on every pull request into main; the jobs decide which ones test. */
test.skip('Pull requests into main trigger the train tests workflow', () => {
  expect(Object.keys(train().on)).toEqual(['pull_request']);
  expect(train().on.pull_request?.branches).toEqual(['main']);
});

/** The train and its fix trains run the same suite command as tests.yml, so a train tests what main would (#1800). */
test.skip('A pull request from train or a train fix runs the suite tests.yml runs', () => {
  expect(suiteCommand(trainJob())).toBeDefined();
  expect(suiteCommand(trainJob())).toBe(suiteCommand(workflow('tests.yml').jobs.tests ?? {}));
  expect(evaluate(callIf(), pr('train'))).toBe(true);
  expect(evaluate(callIf(), pr('train-fix-12'))).toBe(true);
  // Each kind of train is named for what it is (#2580).
  for (const branch of ['train-2', 'split-40-a', 'split-40-ab', 'fork-15']) {
    expect(evaluate(callIf(), pr(branch))).toBe(true);
  }
});

/** Kevin asked that a train run take one runner job (#2359): the suite, the budget and the "Train tests" result share it, so a train holds few of the account's concurrent runner jobs. */
test.skip('A train run starts one runner job', () => {
  expect(jobsStarted('train')).toBe(1);
  expect(jobsStarted('train-fix-3')).toBe(1);
});

/** The budget runs after the suite in the same job, so the suite's load doesn't move its numbers (#268, #2359). */
test.skip('The train job runs the budget after the suite', () => {
  const steps = trainJob().steps ?? [];
  const budget = steps.findIndex(step => step.env?.SUITE === 'budget' && step.run?.includes('tests/docker/run.sh'));
  const tests = steps.findIndex(step => step.run === suiteCommand(trainJob()));
  expect(tests).toBeGreaterThanOrEqual(0);
  expect(budget).toBeGreaterThan(tests);
});

/** Kevin's stopgap until flaky specs are removed at the root (#3532): a train retries each failed spec up to 3 times before it counts as failed, so a flake doesn't split the train and name a false culprit. Only the failed specs rerun, never the suite, and main's own run keeps no retries. */
test.skip('A train retries a failed spec up to 3 times, and main does not', () => {
  const suiteStep = (job: Job) => runs(job).find(step => step.env?.SUITE === undefined);
  expect(suiteStep(trainJob())?.env?.RETRY).toBe('3');
  expect(suiteStep(workflow('tests.yml').jobs.tests ?? {})?.env?.RETRY).toBeUndefined();
  // The container sees only the variables compose names, so RETRY must pass through to vitest.
  const compose = parse(readFileSync(path('tests/docker/compose.yaml'), 'utf8'));
  expect(Object.keys(compose.services.tests.environment)).toContain('RETRY');
});

/** A feeder rides the train, so testing it alone would spend runners for nothing. Its branch name must not match by prefix alone. */
test.skip('A feeder pull request runs no tests', () => {
  expect(evaluate(callIf(), pr('issue-1800'))).toBe(false);
  expect(evaluate(callIf(), pr('trainee'))).toBe(false);
  expect(Object.keys(workflow('tests.yml').on)).toEqual(['workflow_dispatch']);
});

/** "Train tests" is the one required check. A skipped job counts as passed for it, so a feeder's skipped job must carry another name. */
test.skip('A train pull request reports the stable "Train tests" check, and a feeder never does', () => {
  const checks = Object.entries(train().jobs).filter(([, job]) => job.uses === undefined);
  const reported = (headRef: string) =>
    checks.filter(([, job]) => job.if === undefined || evaluate(job.if, pr(headRef)) === true).map(check => nameOf(check, headRef));
  expect(reported('train')).toEqual(['Train tests']);
  expect(reported('train-fix-3')).toEqual(['Train tests']);
  expect(reported('split-40-a')).toEqual(['Train tests']);
  expect(reported('fork-15')).toEqual(['Train tests']);
  // A skipped job counts as passed for a required check, so a feeder's skipped job must carry another name.
  expect(checks.map(check => nameOf(check, 'issue-1800'))).not.toContain('Train tests');
});
