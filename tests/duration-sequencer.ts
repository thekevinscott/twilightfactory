import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { DURATIONS_FILE, pack } from '../.github/scripts/test-durations.mjs';

// Shards by each file's duration on main's last run, not by count (#1590). Without the file, vitest's own split.
export default class DurationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    let times: Record<string, number>;
    try {
      times = JSON.parse(readFileSync(join(root, DURATIONS_FILE), 'utf8'));
    } catch {
      return super.shard(files);
    }
    const byPath = new Map(files.map(spec => [relative(root, spec.moduleId), spec]));
    const mine = pack([...byPath.keys()], times, shard.count)[shard.index - 1] ?? [];
    return mine.map(path => byPath.get(path) as TestSpecification);
  }
}
