// Picks the specs a branch's diff against main touches. Specs drive tf through a pty and
// don't import src, so the link from source to spec is by name, not by import graph.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Sources whose specs go by another name.
const MAPPED = {
  'packages/twilight-factory/src/claude-executable.ts': 'claude-binary',
  'packages/twilight-factory/docs/context.md': 'context',
};

const SHARED = [
  /^tests\/[^/]+\.ts$/,
  /^tests\/docker\//,
  /^packages\/test-proxy\//,
  /(?:^|\/)package\.json$/,
  /(?:^|\/)pnpm-(?:lock|workspace)\.yaml$/,
  /(?:^|\/)patches\//,
  /(?:^|\/)tsconfig\.json$/,
  /^justfile$/,
];

const LINT_ONLY = [/\.md$/, /^docs\//, /^LICENSE$/, /^biome\.jsonc$/, /^lefthook\.yml$/, /^\.gitignore$/, /^\.github\/workflows\//];

// Packages' own unit tests are not in the vitest include, so they never run in CI (#2361).
const OUTSIDE_SUITE = [/^packages\/(?:state-machines\/)?[^/]+\/tests\//, /^packages\/(?:state-machines\/)?[^/]+\/src\/.*\.test\.ts$/];

// Spec files in the vitest include. An added or changed one runs repeatedly, so a timing flake shows before merge.
const SPEC_FILE = [/^tests\/.*\.test\.ts$/];

const FULL = Symbol('full');
const NOTHING = Symbol('nothing');
// tests/budget: timing budgets, which run with SUITE=budget in a job of their own (#268).
const BUDGET = Symbol('budget');
const BUDGET_DIR = 'tests/budget/';

const folderOf = path => `${path.slice(0, path.lastIndexOf('/'))}/`;

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Specs sit in folders named for what they guard, not for the package they cover (#2626), so a name
// matches a spec file or folder at the top of tests/specs or one folder down.
const byName = (specs, name) => {
  const at = `^tests/specs/(?:[^/]+/)?${escapeRegExp(name)}`;
  const file = new RegExp(`${at}\\.test\\.ts$`);
  const found = specs.find(spec => file.test(spec));
  if (found) {
    return found;
  }
  const folder = new RegExp(`${at}/`);
  return specs.map(spec => spec.match(folder)?.[0]).find(Boolean) ?? null;
};

const specFile = ({ status, path }) => {
  if (status === 'D') {
    return [NOTHING, 'deleted'];
  }
  return path.endsWith('.test.ts') ? [path, 'changed spec'] : [folderOf(path), 'helper in a spec folder'];
};

const fixture = (specs, name) => {
  const folders = new Set(specs.map(folderOf).filter(folder => folder.endsWith(`/${name}/`)));
  return folders.size === 1 ? [[...folders][0], 'fixture folder of the same name'] : [FULL, 'fixture with no single spec folder of its name'];
};

const source = (specs, name) => {
  const spec = byName(specs, name);
  return spec ? [spec, 'spec of the same name'] : [FULL, 'no spec of the same name'];
};

const classify = (change, specs) => {
  const { path } = change;
  if (MAPPED[path]) {
    const spec = byName(specs, MAPPED[path]);
    return spec ? [spec, 'mapped'] : [FULL, 'mapped to no spec'];
  }
  if (OUTSIDE_SUITE.some(pattern => pattern.test(path))) {
    return [NOTHING, 'package test outside the spec suite'];
  }
  if (SHARED.some(pattern => pattern.test(path))) {
    return [FULL, 'shared by every spec'];
  }
  if (LINT_ONLY.some(pattern => pattern.test(path))) {
    return [NOTHING, 'covered by lint only'];
  }
  if (path.startsWith('tests/specs/')) {
    return specFile(change);
  }
  if (path.startsWith(BUDGET_DIR)) {
    return [BUDGET, 'timing budget'];
  }

  const fixtureMatch = path.match(/^tests\/fixtures\/(?<name>[^/]+)\//);
  if (fixtureMatch) {
    return fixture(specs, fixtureMatch.groups.name);
  }
  const packageMatch = path.match(/^packages\/[^/]+\/src\/(?<name>[^/]+)\.ts$/);
  if (packageMatch) {
    return source(specs, packageMatch.groups.name);
  }
  const scriptMatch = path.match(/^\.github\/scripts\/(?<name>[^/]+)\.mjs$/);
  if (scriptMatch) {
    return source(specs, scriptMatch.groups.name);
  }

  return [FULL, 'matches no rule'];
};

const repeated = changes =>
  changes
    // A budget repeats in its own job, which already runs it twice.
    .filter(({ status, path }) => status !== 'D' && !path.startsWith(BUDGET_DIR) && SPEC_FILE.some(pattern => pattern.test(path)))
    .map(({ path }) => path)
    .sort();

export const select = (changes, specs) => {
  const repeat = repeated(changes);
  const reasons = changes.map(change => {
    const [target, why] = classify(change, specs);
    return { path: change.path, target, why };
  });
  if (reasons.some(({ target }) => target === FULL)) {
    return { mode: 'full', specs: [], budget: true, repeat, reasons };
  }
  const budget = reasons.some(({ target }) => target === BUDGET);
  const targets = new Set(reasons.map(({ target }) => target).filter(target => typeof target === 'string'));
  const covered = target => [...targets].some(other => other !== target && other.endsWith('/') && target.startsWith(other));
  const chosen = [...targets].filter(target => !covered(target)).sort();
  return { mode: chosen.length > 0 || budget ? 'subset' : 'none', specs: chosen, budget, repeat, reasons };
};

// One job per entry. The full suite outgrew one 5-minute step, so it splits like tests.yml.
const SHARDS = 4;

// Every spec the diff selects runs this many times, in parallel jobs, so a flake fails here instead of on main (#347).
const PASSES = 2;

const passes = jobs => Array.from({ length: PASSES }, (_, pass) => jobs.map(job => ({ ...job, name: `${job.name}, pass ${pass + 1}/${PASSES}` }))).flat();

export const shards = ({ mode, specs, budget = false }) => {
  const budgets = budget ? [{ name: 'budget', args: '', suite: 'budget' }] : [];
  if (mode === 'full') {
    return passes([...Array.from({ length: SHARDS }, (_, i) => ({ name: `full ${i + 1}/${SHARDS}`, args: `--shard=${i + 1}/${SHARDS}` })), ...budgets]);
  }
  const subset = specs.length > 0 ? [{ name: 'subset', args: specs.join(' ') }] : [];
  if (mode === 'subset') {
    return passes([...subset, ...budgets]);
  }
  return [{ name: 'lint only', args: '' }];
};

// Flags whose next arg is a value, never a spec path.
const VALUE_FLAGS = new Set(['-t', '--testNamePattern', '--shard', '--repeats', '--project']);

// `tf test`'s args (#1650). A path under tests/budget runs only with SUITE=budget, so it gets a job of its own (#2386).
export const named = args => {
  const paths = args.map((arg, i) => !(arg.startsWith('-') || VALUE_FLAGS.has(args[i - 1])) && (arg.includes('/') || arg.endsWith('.test.ts')));
  const budget = args.map((arg, i) => paths[i] && arg.replace(/^\.\//, '').startsWith(BUDGET_DIR.slice(0, -1)));
  const specs = args.filter((_, i) => !budget[i]);
  const budgetArgs = args.filter((_, i) => budget[i] || !paths[i]);
  const others = paths.some((path, i) => path && !budget[i]);
  return [
    ...(others || !budget.some(Boolean) ? [{ name: 'specs', args: JSON.stringify(specs), suite: '' }] : []),
    ...(budget.some(Boolean) ? [{ name: 'budget', args: JSON.stringify(budgetArgs), suite: 'budget' }] : []),
  ];
};

const label = target => {
  if (target === FULL) {
    return 'full suite';
  }
  if (target === NOTHING) {
    return 'no specs';
  }
  if (target === BUDGET) {
    return 'timing budgets';
  }
  return target;
};

const main = () => {
  if (process.env.ARGS) {
    const jobs = named(JSON.parse(process.env.ARGS));
    console.log(jobs.map(({ name, args }) => `${name}: ${args}`).join('\n'));
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `named=${JSON.stringify({ include: jobs })}\n`);
    }
    return;
  }
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const base = git('merge-base', process.env.BASE ?? 'origin/main', 'HEAD');
  const changes = git('diff', '--name-status', '--no-renames', base, 'HEAD')
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [status, path] = line.split('\t');
      return { status, path };
    });
  const specs = git('ls-files', 'tests/specs/**/*.test.ts').split('\n').filter(Boolean);

  const { mode, specs: chosen, budget, repeat, reasons } = select(changes, specs);
  for (const { path, target, why } of reasons) {
    console.log(`${path} -> ${label(target)} (${why})`);
  }
  console.log(`Mode: ${mode}`);
  for (const spec of chosen) {
    console.log(`  ${spec}`);
  }
  console.log(`Budgets: ${budget ? 'yes' : 'no'}`);
  console.log(`Repeat: ${repeat.length > 0 ? '' : 'none'}`);
  for (const spec of repeat) {
    console.log(`  ${spec}`);
  }
  if (process.env.GITHUB_OUTPUT) {
    const matrix = JSON.stringify({ include: shards({ mode, specs: chosen, budget }) });
    appendFileSync(process.env.GITHUB_OUTPUT, `mode=${mode}\nrepeat=${repeat.join(' ')}\nmatrix=${matrix}\n`);
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
