/**
 * CI loads the test image straight into docker from the Actions cache when the Dockerfile has not changed. Booting buildx and exporting a fully cached image cost each job 25-45s (#2028).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

interface Step {
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
}

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');
const steps = (): Step[] => parse(read('.github/actions/setup-tests/action.yml')).runs.steps;
const imageKey = (step: Step) => step.with?.key?.startsWith('test-image-');

/** How each job gets the tf-tests image before it installs the repo inside it (#2028). */
describe.skip('The test image in CI', () => {
  /** The key hashes the Dockerfile, so an edit to it misses and builds afresh. */
  test('is restored from a cache keyed on the Dockerfile', () => {
    const restore = steps().find(step => step.uses?.startsWith('actions/cache/restore@') && imageKey(step));
    expect(restore?.with?.key).toContain("hashFiles('tests/docker/Dockerfile')");
    expect(restore?.id).toBeTruthy();
  });

  /** A hit loads the saved image with plain docker, and buildx never starts. */
  test('loads with docker load on a hit and builds with buildx only on a miss', () => {
    const all = steps();
    const id = all.find(step => step.uses?.startsWith('actions/cache/restore@') && imageKey(step))?.id;
    const hit = `steps.${id}.outputs.cache-hit`;
    const load = all.find(step => step.run?.includes('docker load'));
    expect(load?.if).toBe(`${hit} == 'true'`);
    for (const action of ['docker/setup-buildx-action@', 'docker/build-push-action@']) {
      expect(all.find(step => step.uses?.startsWith(action))?.if).toBe(`${hit} != 'true'`);
    }
  });

  /** Only main writes the cache, as with the other caches, so branches don't evict each other. */
  test('is saved by main after a miss', () => {
    const save = steps().find(step => step.uses?.startsWith('actions/cache/save@') && imageKey(step));
    expect(save?.if).toContain("github.ref == 'refs/heads/main'");
    expect(save?.if).toContain("!= 'true'");
  });
});
