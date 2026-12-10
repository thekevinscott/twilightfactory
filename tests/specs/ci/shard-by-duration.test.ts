/**
 * CI splits the specs across shards by how long each file took on main, not by file count, so the shards finish at about the same time (#1590).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';
import { DURATIONS_FILE, durations, pack } from '../../../.github/scripts/test-durations.mjs';
import DurationSequencer from '../../duration-sequencer.ts';

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');

/** Count-based sharding left the slowest shard at 1.8x the fastest (#1590). */
describe('Shards split by duration', () => {
  /** Durations come from each shard's vitest JSON report, keyed by path from the repo root so every shard reads the same keys. */
  test("It maps each spec file, relative to the root, to its duration in a shard's JSON report", () => {
    const reports = [
      { testResults: [{ name: '/repo/tests/a.test.ts', startTime: 1000, endTime: 1500 }] },
      { testResults: [{ name: '/repo/tests/b.test.ts', startTime: 2000, endTime: 2250 }] },
    ];
    expect(durations(reports, '/repo')).toEqual({ 'tests/a.test.ts': 500, 'tests/b.test.ts': 250 });
  });

  /** Greedy packing, longest file first. By count, two files a shard, this case would be 80s against 40s. */
  test('It packs files longest first into the least loaded shard', () => {
    // By count, two files a shard, this would be 80s against 40s.
    expect(pack(['a', 'big', 'b', 'c'], { big: 60, a: 20, b: 20, c: 20 }, 2)).toEqual([['big'], ['a', 'b', 'c']]);
  });

  /** A spec added since main's last run has no duration yet; it must still land in a shard rather than drop out. */
  test('A file with no known duration counts as the mean, so a new spec still runs', () => {
    const shards = pack(['a', 'b', 'new'], { a: 30, b: 10 }, 2);
    expect(shards.flat().sort()).toEqual(['a', 'b', 'new']);
    expect(shards).toEqual([['a'], ['new', 'b']]);
  });

  /** The sequencer reads the durations file from disk and hands each shard only its own files. */
  test('The sequencer gives each shard its part of the packing, from the durations file under the root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'shard-by-duration-'));
    mkdirSync(join(root, '.cache/test-durations'), { recursive: true });
    writeFileSync(join(root, DURATIONS_FILE), JSON.stringify({ 'tests/big.test.ts': 75, 'tests/a.test.ts': 20, 'tests/b.test.ts': 20 }));
    const specs = ['big', 'a', 'b'].map(name => ({ moduleId: join(root, `tests/${name}.test.ts`) }));
    const shard = (index: number) =>
      new DurationSequencer({ config: { root, shard: { index, count: 2 } } } as never).shard(specs as never) as Promise<{ moduleId: string }[]>;
    expect((await shard(1)).map(spec => spec.moduleId)).toEqual([join(root, 'tests/big.test.ts')]);
    expect((await shard(2)).map(spec => spec.moduleId).sort()).toEqual([join(root, 'tests/a.test.ts'), join(root, 'tests/b.test.ts')]);
  });

  /** Without this line vitest falls back to its default sharding and the packing is never used. */
  test('The vitest config shards with the duration sequencer', () => {
    expect(read('tests/vitest.config.ts')).toMatch(/sequencer: DurationSequencer/);
  });

  /**
   * Durations come only from main's runs, and every shard must have them before its tests start. A job of their own saves them,
   * only on main, so a train runs no job but its tests (#2454).
   */
  test("Main's durations job saves the durations, and every shard restores them before it runs", () => {
    const { jobs } = parse(read('.github/workflows/tests.yml'));
    expect(Object.keys(jobs)).toContain('durations');
    const { durations: job } = jobs;
    const write = job.steps.findIndex((step: { run?: string }) => step.run?.includes('.github/scripts/test-durations.mjs'));
    const save = job.steps.findIndex(
      (step: { uses?: string; with?: { path?: string } }) => step.uses?.startsWith('actions/cache/save@') && step.with?.path === '.cache/test-durations',
    );
    expect(write).toBeGreaterThan(-1);
    expect(save).toBeGreaterThan(write);
    expect(job.if).toContain("github.ref == 'refs/heads/main'");
    const { steps } = jobs.tests;
    const restore = steps.findIndex(
      (step: { uses?: string; with?: { path?: string } }) => step.uses?.startsWith('actions/cache/restore@') && step.with?.path === '.cache/test-durations',
    );
    const run = steps.findIndex((step: { run?: string }) => step.run?.includes('tests/docker/run.sh'));
    expect(restore).toBeGreaterThan(-1);
    expect(run).toBeGreaterThan(restore);
  });

  /** Kevin never asked for the median report, so CI no longer runs it (#2454). */
  test('CI runs no median job', () => {
    const { jobs } = parse(read('.github/workflows/tests.yml'));
    expect(Object.keys(jobs)).not.toContain('median');
  });
});
