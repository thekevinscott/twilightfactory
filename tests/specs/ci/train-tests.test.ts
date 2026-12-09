/**
 * The train-tests workflow runs the suite only on train pull requests and reports the one required "Train tests" check. Feeder pull requests run nothing, since the train tests them in a batch (#1798, #1800).
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

interface Job {
  name?: string;
  if?: string;
  uses?: string;
  needs?: string | string[];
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
const callIf = () => Object.values(train().jobs).find(job => job.uses === './.github/workflows/tests.yml')?.if ?? "''";

/** GitHub runs this workflow on every pull request into main; the jobs decide which ones test. */
test('Pull requests into main trigger the train tests workflow', () => {
  expect(Object.keys(train().on)).toEqual(['pull_request']);
  expect(train().on.pull_request?.branches).toEqual(['main']);
});

/** tests.yml is reused through workflow_call, so the train and its fix trains run the same suite as main. */
test('A pull request from train or a train fix runs tests.yml', () => {
  expect(workflow('tests.yml').on).toHaveProperty('workflow_call');
  expect(evaluate(callIf(), pr('train'))).toBe(true);
  expect(evaluate(callIf(), pr('train-fix-12'))).toBe(true);
});

/** A feeder rides the train, so testing it alone would spend runners for nothing. Its branch name must not match by prefix alone. */
test('A feeder pull request runs no tests', () => {
  expect(evaluate(callIf(), pr('issue-1800'))).toBe(false);
  expect(evaluate(callIf(), pr('trainee'))).toBe(false);
  expect(Object.keys(workflow('tests.yml').on).sort()).toEqual(['workflow_call', 'workflow_dispatch']);
});

const nameOf = ([id, job]: [string, Job], headRef: string) => (job.name?.includes('${{') ? String(evaluate(job.name, pr(headRef))) : (job.name ?? id));

/** "Train tests" is the one required check. A skipped job counts as passed for it, so a feeder's skipped job must carry another name. */
test('A train pull request reports the stable "Train tests" check, and a feeder never does', () => {
  const checks = Object.entries(train().jobs).filter(([, job]) => job.uses === undefined);
  const reported = (headRef: string) =>
    checks.filter(([, job]) => job.if === undefined || evaluate(job.if, pr(headRef)) === true).map(check => nameOf(check, headRef));
  expect(reported('train')).toEqual(['Train tests']);
  expect(reported('train-fix-3')).toEqual(['Train tests']);
  // A skipped job counts as passed for a required check, so a feeder's skipped job must carry another name.
  expect(checks.map(check => nameOf(check, 'issue-1800'))).not.toContain('Train tests');
});
