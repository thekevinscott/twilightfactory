// Picks the specs a branch's diff against main touches. Specs drive tf through a pty and
// don't import src, so the link from source to spec is by name, not by import graph.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAPPED = {
  'packages/twilight-factory/src/claude-executable.ts': 'tests/specs/twilight-factory/claude-binary/',
  'packages/twilight-factory/docs/context.md': 'tests/specs/twilight-factory/context/',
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

// Packages whose tests/ folder is in tests/vitest.config.ts. Any change inside one also runs that folder.
const TESTED_PACKAGES = [/^packages\/gh\//, /^packages\/state-machines\/[^/]+\//];

// Other packages' own tests are not in the vitest include, so they never run in CI.
const OUTSIDE_SUITE = [/^packages\/[^/]+\/tests\//, /^packages\/[^/]+\/src\/.*\.test\.ts$/];

// Spec files in the vitest include. An added or changed one runs repeatedly, so a timing flake shows before merge.
const SPEC_FILE = [/^tests\/.*\.test\.ts$/, /^packages\/(?:gh|test-proxy)\/tests\/.*\.test\.ts$/, /^packages\/state-machines\/[^/]+\/tests\/.*\.test\.ts$/];

const FULL = Symbol('full');
const NOTHING = Symbol('nothing');
// tests/budget: timing budgets, which run with SUITE=budget in a job of their own (#268).
const BUDGET = Symbol('budget');
const BUDGET_DIR = 'tests/budget/';

const folderOf = path => `${path.slice(0, path.lastIndexOf('/'))}/`;

const byName = (specs, prefix, name) => {
  const file = `${prefix}${name}.test.ts`;
  if (specs.includes(file)) {
    return file;
  }
  const folder = `${prefix}${name}/`;
  return specs.some(spec => spec.startsWith(folder)) ? folder : null;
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

const source = (specs, prefix, name) => {
  const spec = byName(specs, prefix, name);
  return spec ? [spec, 'spec of the same name'] : [FULL, 'no spec of the same name'];
};

const packageTests = path => {
  const root = TESTED_PACKAGES.map(pattern => path.match(pattern)?.[0]).find(Boolean);
  return root ? `${root}tests/` : null;
};

const classify = (change, specs) => {
  const { path } = change;
  if (MAPPED[path]) {
    return [MAPPED[path], 'mapped'];
  }
  if (packageTests(path) && path.startsWith(packageTests(path))) {
    return [packageTests(path), 'package test'];
  }
  if (SHARED.some(pattern => pattern.test(path))) {
    return [FULL, 'shared by every spec'];
  }
  if (LINT_ONLY.some(pattern => pattern.test(path))) {
    return [NOTHING, 'covered by lint only'];
  }
  if (OUTSIDE_SUITE.some(pattern => pattern.test(path))) {
    return [NOTHING, 'package test outside the spec suite'];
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
  const packageMatch = path.match(/^packages\/(?<pkg>[^/]+)\/src\/(?<name>[^/]+)\.ts$/);
  if (packageMatch) {
    return source(specs, `tests/specs/${packageMatch.groups.pkg}/`, packageMatch.groups.name);
  }
  const scriptMatch = path.match(/^\.github\/scripts\/(?<name>[^/]+)\.mjs$/);
  if (scriptMatch) {
    return source(specs, 'tests/specs/', scriptMatch.groups.name);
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
  const owned = changes.map(({ path }) => packageTests(path)).filter(Boolean);
  const targets = new Set([...reasons.map(({ target }) => target).filter(target => typeof target === 'string'), ...owned]);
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
    const own = packageTests(path);
    const plus = own && own !== target ? `, plus ${own} (package tests)` : '';
    console.log(`${path} -> ${label(target)} (${why})${plus}`);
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
