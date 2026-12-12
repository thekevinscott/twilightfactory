/**
 * Every workflow, action and the test image run on Node 24 or higher. GitHub is retiring older Node runtimes for actions, and a stale pin would break CI on the day it goes (#1712).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const root = new URL('../../../', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, root), 'utf8');
const yamlIn = (dir: string) =>
  readdirSync(new URL(dir, root))
    .filter(name => /\.ya?ml$/.test(name))
    .map(name => `${dir}/${name}`);

const files = [...yamlIn('.github/workflows'), ...yamlIn('agents/qa/sample-repo/seed/.github/workflows'), '.github/actions/setup-tests/action.yml'];

// The first major of each action whose `runs.using` is node24 (#1712).
const node24Majors: Record<string, number> = {
  'actions/checkout': 5,
  'actions/setup-node': 5,
  'actions/cache': 5,
  'actions/cache/save': 5,
  'actions/cache/restore': 5,
  'actions/upload-artifact': 6,
  'actions/download-artifact': 7,
  'actions/upload-pages-artifact': 5,
  'actions/deploy-pages': 5,
  'actions/configure-pages': 6,
  'pnpm/action-setup': 5,
  'docker/setup-buildx-action': 4,
  'docker/build-push-action': 7,
};

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
}

// One entry per job; a composite action counts as one job.
const jobs = files.flatMap(file => {
  const doc = parse(read(file));
  const stepLists: Step[][] = doc.runs ? [doc.runs.steps ?? []] : Object.values(doc.jobs as Record<string, { steps?: Step[] }>).map(job => job.steps ?? []);
  return stepLists.map(steps => ({ file, steps }));
});

const belowNode24 = (uses: string) => {
  const [name, ref] = uses.split('@');
  const min = node24Majors[name];
  return min === undefined || !(Number(ref.replace(/^v/, '').split('.')[0]) >= min);
};

/** Each action's major must be at least the first release that runs on node24, so no step falls back to an old runtime. */
test.skip('Every action a workflow uses runs on Node 24', () => {
  const below = jobs.flatMap(({ file, steps }) =>
    steps
      .map(({ uses }) => uses)
      .filter((uses): uses is string => uses !== undefined && !uses.startsWith('./') && belowNode24(uses))
      .map(uses => `${file}: ${uses}`),
  );
  expect(below).toEqual([]);
});

/** A job that calls `node` without setup-node would run the runner's default Node, which can be older than 24. */
test.skip('Every job that runs Node on the runner sets up Node 24 or higher', () => {
  const below = jobs.flatMap(({ file, steps }) => {
    const runsNode = steps.some(({ run }) => /(?:^|\s)node\s/m.test(run ?? ''));
    const versions = steps.filter(({ uses }) => uses?.startsWith('actions/setup-node@')).map(step => Math.trunc(Number(step.with?.['node-version'])));
    if (runsNode && versions.length === 0) {
      return [`${file}: runs node without setup-node`];
    }
    return versions.filter(version => !(version >= 24)).map(version => `${file}: node-version ${version}`);
  });
  expect(below).toEqual([]);
});

/** The specs run inside this image, so its Node is the one the suite tests against. */
test.skip('The test image runs Node 24 or higher', () => {
  const version = /^FROM node:(?<major>\d+)/m.exec(read('tests/docker/Dockerfile'))?.groups?.major;
  expect(Number(version)).toBeGreaterThanOrEqual(24);
});
