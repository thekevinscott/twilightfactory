/**
 * How pr-tests.yml picks the specs to run from a branch's diff against main: a subset when the change maps to specs, the full suite when it touches shared files, nothing for docs (#175).
 */
import { describe, expect, test } from 'vitest';
import { select } from '../../../.github/scripts/pr-tests.mjs';

const specs = [
  'tests/specs/gh/gh.test.ts',
  'tests/specs/gh/pull-requests.test.ts',
  'tests/specs/main-is-green/decide.test.ts',
  'tests/specs/pr-tests/select.test.ts',
  'tests/specs/twilight-factory/basic.test.ts',
  'tests/specs/twilight-factory/claude-binary/claude-binary.test.ts',
  'tests/specs/twilight-factory/context/context.test.ts',
  'tests/specs/twilight-factory/pr-pane/pr-pane.test.ts',
  'tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts',
  'tests/specs/twilight-factory/chat-context/chat-context.test.ts',
];

const pick = (...paths: string[]) =>
  select(
    paths.map(path => (path.startsWith('D ') ? { status: 'D', path: path.slice(2) } : { status: 'M', path })),
    specs,
  );

/** Pure units over `select()`, fed a fixed list of the repo's specs. */
describe('Spec files', () => {
  /** A spec change runs that spec alone. */
  test('an added or modified spec runs on its own', () => {
    expect(pick('tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts'],
    });
  });

  /** A deleted spec has nothing to run. */
  test('a deleted spec runs nothing', () => {
    expect(pick('D tests/specs/twilight-factory/old/old.test.ts')).toMatchObject({ mode: 'none', specs: [] });
  });

  /** A helper serves the specs beside it, so they all run. */
  test('a helper inside a spec folder runs that folder', () => {
    expect(pick('tests/specs/twilight-factory/chat-context/session.mjs')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/chat-context/'],
    });
  });
});

/** A source file maps to specs by name, so a change runs only the specs that cover it. */
describe('Source files', () => {
  /** A source file named like a spec folder runs that folder. */
  test('a source file runs the spec folder of the same name', () => {
    expect(pick('packages/twilight-factory/src/pr-pane.ts')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/pr-pane/'],
    });
  });

  /** A source file named like a spec file runs that file, plus its package's own tests. */
  test('a source file runs the spec file of the same name and its package tests', () => {
    expect(pick('packages/gh/src/pull-requests.ts')).toMatchObject({
      mode: 'subset',
      specs: ['packages/gh/tests/', 'tests/specs/gh/pull-requests.test.ts'],
    });
  });

  /** Some sources have names that match no spec, so a map points them at their folder. */
  test('a mapped source file runs its mapped folder', () => {
    expect(pick('packages/twilight-factory/src/claude-executable.ts')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/claude-binary/'],
    });
  });

  /** The context doc is what tf prints with `tf context`, so its spec checks the output. */
  test('the context doc runs the context spec', () => {
    expect(pick('packages/twilight-factory/docs/context.md')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/context/'],
    });
  });

  /** A script under .github/scripts maps to its spec folder by name, like source files. */
  test('a GitHub script runs the spec folder of the same name', () => {
    expect(pick('.github/scripts/main-is-green.mjs')).toMatchObject({ mode: 'subset', specs: ['tests/specs/main-is-green/'] });
  });

  /** When nothing maps a source file to specs, nothing can rule out what it breaks, so everything runs. */
  test('a source file with no matching spec runs the full suite', () => {
    expect(pick('packages/twilight-factory/src/cli.ts')).toMatchObject({ mode: 'full' });
  });
});

/** Fixtures map to the specs that read them, by folder name. */
describe('Fixtures', () => {
  /** A fixture folder named for a spec folder runs it. */
  test('a fixture runs the spec folder of the same name', () => {
    expect(pick('tests/fixtures/pr-pane/notice/api.github.com/repos/x/y/pulls.json')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/pr-pane/'],
    });
  });

  /** A fixture no spec folder claims may be shared, so everything runs. */
  test('a fixture with no spec folder of that name runs the full suite', () => {
    expect(pick('tests/fixtures/shared/thing.json')).toMatchObject({ mode: 'full' });
  });
});

/** Files every spec depends on run everything. */
describe('Shared files', () => {
  /** The setup, config, image, proxy, manifests, patches, lockfile and justfile all reach every spec. */
  test.each([
    'tests/setup.ts',
    'tests/vitest.config.ts',
    'tests/docker/Dockerfile',
    'packages/test-proxy/src/index.ts',
    'package.json',
    'packages/twilight-factory/package.json',
    'packages/twilight-factory/patches/pi-subagents@0.90.0.patch',
    'pnpm-lock.yaml',
    'justfile',
  ])('%s runs the full suite', path => {
    expect(pick(path)).toMatchObject({ mode: 'full', specs: [] });
  });

  /** Running the subset as well would add nothing. */
  test('a full-suite file wins over a subset', () => {
    expect(pick('packages/twilight-factory/src/pr-pane.ts', 'tests/setup.ts')).toMatchObject({ mode: 'full', specs: [] });
  });
});

/** Tests inside a package run on their own. */
describe('Package tests', () => {
  /** A change to a package test runs that package's tests folder. */
  test.each([
    ['packages/gh/tests/gh.test.ts', 'packages/gh/tests/'],
    ['packages/state-machines/state-machine/tests/machine.test.ts', 'packages/state-machines/state-machine/tests/'],
  ])('a change to %s runs its package tests', (path, folder) => {
    expect(pick(path)).toMatchObject({ mode: 'subset', specs: [folder] });
  });
});

/** Docs, lint config and workflows can't change what a spec does. CI no longer lints either (#1831), so these run nothing. */
describe('Lint only', () => {
  /** Each of these runs no specs. */
  test.each(['README.md', 'docs/notes.md', 'AGENTS.md', 'biome.jsonc', '.github/workflows/tests.yml'])('%s runs no specs', path => {
    expect(pick(path)).toMatchObject({ mode: 'none', specs: [] });
  });

  /** With no change there is nothing to test. */
  test('an empty diff runs no specs', () => {
    expect(pick()).toMatchObject({ mode: 'none', specs: [] });
  });
});

/** The job prints why each file chose what it did (`.github/scripts/pr-tests.mjs`), so a reader can check the choice. */
describe('Reasons', () => {
  /** A file with no reason would be a choice nobody can explain. */
  test('every changed file gets a reason', () => {
    const { reasons } = pick('README.md', 'packages/twilight-factory/src/pr-pane.ts');
    expect(reasons.map(({ path }: { path: string }) => path)).toEqual(['README.md', 'packages/twilight-factory/src/pr-pane.ts']);
  });

  /** Specs chosen by several files run once, in a stable order. */
  test('specs from several files are merged and sorted', () => {
    expect(pick('packages/twilight-factory/src/pr-pane.ts', 'tests/specs/gh/gh.test.ts', 'tests/fixtures/pr-pane/x.json').specs).toEqual([
      'tests/specs/gh/gh.test.ts',
      'tests/specs/twilight-factory/pr-pane/',
    ]);
  });

  /** A folder already covers its files, so listing one would run it twice. */
  test('a spec inside a chosen folder is not listed again', () => {
    expect(pick('packages/twilight-factory/src/pr-pane.ts', 'tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts').specs).toEqual([
      'tests/specs/twilight-factory/pr-pane/',
    ]);
  });
});
