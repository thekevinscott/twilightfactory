/** The retired `run_from` setting has no effect on `tf run` (#1698). */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

// A repo with `config` whose .worktrees/green holds a build of tf that only says it ran.
const repoWithGreenBuild = (config: string) => {
  const repo = gitRepo();
  writeFileSync(path.join(repo, '.twilightfactory.toml'), config);
  const dist = path.join(repo, '.worktrees/green/packages/twilight-factory/dist');
  mkdirSync(dist, { recursive: true });
  writeFileSync(path.join(dist, 'cli.js'), 'console.log("green build: " + process.argv.slice(2).join(" "));\n');
  return repo;
};

const tfRun = (repo: string) =>
  spawnSync(cli[0] ?? 'node', [...cli.slice(1), 'run'], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, GH_TOKEN: 'gho_run_from', XDG_RUNTIME_DIR: runtimeDir() },
  });

/** tf runs from main now that main only moves on a passing train (#1810). An old config that still says `run_from = "green"` must not hand the loop to a stale build in `.worktrees/green`. */
test.skip('With run_from = "green" left in the config, tf run never hands off to a build in .worktrees/green', () => {
  const ran = tfRun(repoWithGreenBuild('run_from = "green"\n'));
  expect(ran.stdout).not.toContain('green build');
}, 15_000);
