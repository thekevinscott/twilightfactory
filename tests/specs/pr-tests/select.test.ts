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

describe('Spec files', () => {
  test('an added or modified spec runs on its own', () => {
    expect(pick('tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts'],
    });
  });

  test('a deleted spec runs nothing', () => {
    expect(pick('D tests/specs/twilight-factory/old/old.test.ts')).toMatchObject({ mode: 'none', specs: [] });
  });

  test('a helper inside a spec folder runs that folder', () => {
    expect(pick('tests/specs/twilight-factory/chat-context/session.mjs')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/chat-context/'],
    });
  });
});

describe('Source files', () => {
  test('a source file runs the spec folder of the same name', () => {
    expect(pick('packages/twilight-factory/src/pr-pane.ts')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/pr-pane/'],
    });
  });

  test('a source file runs the spec file of the same name and its package tests', () => {
    expect(pick('packages/gh/src/pull-requests.ts')).toMatchObject({
      mode: 'subset',
      specs: ['packages/gh/tests/', 'tests/specs/gh/pull-requests.test.ts'],
    });
  });

  test('a mapped source file runs its mapped folder', () => {
    expect(pick('packages/twilight-factory/src/claude-executable.ts')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/claude-binary/'],
    });
  });

  test('the context doc runs the context spec', () => {
    expect(pick('packages/twilight-factory/docs/context.md')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/context/'],
    });
  });

  test('a GitHub script runs the spec folder of the same name', () => {
    expect(pick('.github/scripts/main-is-green.mjs')).toMatchObject({ mode: 'subset', specs: ['tests/specs/main-is-green/'] });
  });

  test('a source file with no matching spec runs the full suite', () => {
    expect(pick('packages/twilight-factory/src/cli.ts')).toMatchObject({ mode: 'full' });
  });
});

describe('Fixtures', () => {
  test('a fixture runs the spec folder of the same name', () => {
    expect(pick('tests/fixtures/pr-pane/notice/api.github.com/repos/x/y/pulls.json')).toMatchObject({
      mode: 'subset',
      specs: ['tests/specs/twilight-factory/pr-pane/'],
    });
  });

  test('a fixture with no spec folder of that name runs the full suite', () => {
    expect(pick('tests/fixtures/shared/thing.json')).toMatchObject({ mode: 'full' });
  });
});

describe('Shared files', () => {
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

  test('a full-suite file wins over a subset', () => {
    expect(pick('packages/twilight-factory/src/pr-pane.ts', 'tests/setup.ts')).toMatchObject({ mode: 'full', specs: [] });
  });
});

describe('Package tests', () => {
  test.each([
    ['packages/gh/tests/gh.test.ts', 'packages/gh/tests/'],
    ['packages/main-state-machine/tests/mainStateMachine.test.ts', 'packages/main-state-machine/tests/'],
    ['packages/state-machines/state-machine/tests/machine.test.ts', 'packages/state-machines/state-machine/tests/'],
  ])('a change to %s runs its package tests', (path, folder) => {
    expect(pick(path)).toMatchObject({ mode: 'subset', specs: [folder] });
  });
});

describe('Lint only', () => {
  test.each(['README.md', 'docs/notes.md', 'AGENTS.md', 'biome.jsonc', '.github/workflows/tests.yml'])('%s runs no specs', path => {
    expect(pick(path)).toMatchObject({ mode: 'none', specs: [] });
  });

  test('an empty diff runs no specs', () => {
    expect(pick()).toMatchObject({ mode: 'none', specs: [] });
  });
});

describe('Reasons', () => {
  test('every changed file gets a reason', () => {
    const { reasons } = pick('README.md', 'packages/twilight-factory/src/pr-pane.ts');
    expect(reasons.map(({ path }: { path: string }) => path)).toEqual(['README.md', 'packages/twilight-factory/src/pr-pane.ts']);
  });

  test('specs from several files are merged and sorted', () => {
    expect(pick('packages/twilight-factory/src/pr-pane.ts', 'tests/specs/gh/gh.test.ts', 'tests/fixtures/pr-pane/x.json').specs).toEqual([
      'tests/specs/gh/gh.test.ts',
      'tests/specs/twilight-factory/pr-pane/',
    ]);
  });

  test('a spec inside a chosen folder is not listed again', () => {
    expect(pick('packages/twilight-factory/src/pr-pane.ts', 'tests/specs/twilight-factory/pr-pane/pr-pane-keys.test.ts').specs).toEqual([
      'tests/specs/twilight-factory/pr-pane/',
    ]);
  });
});
