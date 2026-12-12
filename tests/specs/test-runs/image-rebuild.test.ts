/**
 * tests/docker/run.sh builds the test image only when it has to, checked with a stand-in docker that logs its calls (#1705).
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

// A stand-in docker that logs each call; an image exists once something built it.
const fakeDocker = (dir: string) => {
  const bin = join(dir, 'bin');
  execFileSync('mkdir', ['-p', bin]);
  const docker = join(bin, 'docker');
  writeFileSync(
    docker,
    `#!/usr/bin/env bash
echo "$*" >> "${dir}/calls"
case "$*" in
  "image inspect"*) [ -e "${dir}/built" ] ;;
  build*|*" --build "*) touch "${dir}/built" ;;
esac
exit 0
`,
  );
  chmodSync(docker, 0o755);
  return bin;
};

/** A rebuild took minutes of each local single-spec run (#1705). */
test.skip('A second run.sh call with no Dockerfile change does not rebuild the test image', () => {
  const dir = mkdtempSync(join(tmpdir(), 'run-sh-'));
  const bin = fakeDocker(dir);
  const { TF_TEST_IMAGE: _, ...rest } = process.env;
  const env = { ...rest, PATH: `${bin}:${process.env.PATH}`, TEST_CACHE: join(dir, 'cache') };
  const run = () => execFileSync('tests/docker/run.sh', ['replay', 'some.test.ts'], { cwd: root, env });

  run();
  writeFileSync(join(dir, 'calls'), '');
  run();

  const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean);
  expect(calls.some(call => / run /.test(call))).toBe(true);
  expect(calls.filter(call => /^build|--build/.test(call))).toEqual([]);
});
