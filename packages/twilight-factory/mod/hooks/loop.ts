import type { EngineInterface } from 'claude-code';

import { run } from './home';

// A loop that started before tf's code was last built runs old code. One from before `tf run` exited on new code
// never stops by itself (#658), so the mod stops it and starts it again below.
async function stopIfStale($: EngineInterface, cli: string, unit: string) {
  const shown = await run($, ['systemctl', '--user', 'show', '--timestamp=unix', '-P', 'ExecMainStartTimestamp', unit]);
  const started = /^@(?<seconds>\d+)$/m.exec(shown.stdout)?.groups?.seconds;
  if (!started) {
    return;
  }
  const dist = cli.replace(/\/[^/]+$/, '');
  const newer = await run($, ['find', dist, '-name', '*.js', '-newermt', `@${started}`, '-print', '-quit']);
  if (newer.stdout.trim()) {
    await run($, ['systemctl', '--user', 'stop', unit]);
  }
}

const quote = (assignment: string) => assignment.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%');

// The loop signs the train's merge commits as the bot. The session carries the bot's identity and signing config as
// env; without it git falls back to Kevin's global config and cannot sign (#1905). $.env.get takes only literal names,
// and GIT_CONFIG_KEY_<n> are numbered, so a child process prints the session's env.
async function gitIdentity($: EngineInterface) {
  const printed = await run($, ['env', '-0']);
  const env = new Map(
    printed.stdout
      .split('\0')
      .map(line => line.split('='))
      .filter(([name]) => name?.startsWith('GIT_'))
      .map(([name, ...value]) => [name as string, value.join('=')]),
  );
  const count = Number(env.get('GIT_CONFIG_COUNT')) || 0;
  const config = Array.from({ length: count }, (_, index) => [`GIT_CONFIG_KEY_${index}`, `GIT_CONFIG_VALUE_${index}`]).flat();
  const names = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', ...(count ? ['GIT_CONFIG_COUNT', ...config] : [])];
  return names.flatMap((name): [string, string][] => {
    const value = env.get(name);
    return value === undefined ? [] : [[name, value]];
  });
}

// systemd-run's properties reach only a unit it makes. A session's unit keeps the loop's unit loaded, so the loop starts
// again as its unit was first made (#1313). Runtime drop-ins give every unit of that name the same settings, the SSH
// command included, so systemd's own restart on new code keeps the key (#1404).
async function dropIns($: EngineInterface, unit: string, ssh: string | undefined, identity: [string, string][]) {
  const runtime = await $.env.get('XDG_RUNTIME_DIR');
  if (!runtime) {
    return;
  }
  const dir = `${runtime}/systemd/user/${unit}.d`;
  const files: [string, string][] = [['restart.conf', ['[Service]', 'Restart=on-success', 'RestartSec=1', ''].join('\n')]];
  if (ssh) {
    const quoted = quote(`GIT_SSH_COMMAND=${ssh}`);
    files.push(['ssh.conf', ['[Service]', `Environment="${quoted}"`, ''].join('\n')]);
  }
  if (identity.length > 0) {
    files.push(['git-identity.conf', ['[Service]', ...identity.map(([key, value]) => `Environment="${quote([key, value].join('='))}"`), ''].join('\n')]);
  }
  let changed = false;
  for (const [file, settings] of files) {
    if ((await $.fs.read(`${dir}/${file}`).catch(() => '')) === settings) {
      continue;
    }
    await run($, ['mkdir', '-p', dir]);
    await $.fs.write(`${dir}/${file}`, settings);
    changed = true;
  }
  if (changed) {
    await run($, ['systemctl', '--user', 'daemon-reload']);
  }
}

// systemd refuses a second unit of the same name, so every session asks and one loop runs per repository.
// Each session also runs a unit that lives as long as its Claude Code process and wants the loop; the loop
// stops once no unit wants it, so it outlives every session but the last.
async function daemon($: EngineInterface, cli: string, repo: string, checkout: string) {
  const name = repo.replaceAll(/[^A-Za-z0-9]+/g, '-');
  const claude = (await run($, ['sh', '-c', 'echo $PPID'])).stdout.trim();
  await run($, [
    'systemd-run',
    '--user',
    '--collect',
    `--unit=tf-session-${name}-${claude}`,
    `--property=Wants=tf-run-${name}.service`,
    'tail',
    `--pid=${claude}`,
    '-f',
    '/dev/null',
  ]);
  await stopIfStale($, cli, `tf-run-${name}.service`);
  // The loop pulls main over SSH (#689). The unit carries the key so systemd's restarts on new code keep it (#1328).
  // A loaded unit keeps the environment it was made with, so the key also goes through the user manager for this start.
  const ssh = await $.env.get('GIT_SSH_COMMAND');
  const identity = await gitIdentity($);
  const passed: [string, string][] = [...(ssh ? [['GIT_SSH_COMMAND', ssh] as [string, string]] : []), ...identity];
  const setenv = [...((await $.env.get('GH_TOKEN')) ? ['--setenv=GH_TOKEN'] : []), ...passed.map(([key]) => `--setenv=${key}`)];
  if (passed.length > 0) {
    await run($, ['systemctl', '--user', 'set-environment', ...passed.map(([key, value]) => `${key}=${value}`)]);
  }
  // The loop exits 0 only on new code (#597); systemd starts it again in a second rather than at the next refresh (#1278).
  await dropIns($, `tf-run-${name}.service`, ssh, identity);
  const restart = ['--property=Restart=on-success', '--property=RestartSec=1'];
  const started = await run($, [
    'systemd-run',
    '--user',
    '--collect',
    `--unit=tf-run-${name}`,
    '--property=StopWhenUnneeded=yes',
    ...restart,
    `--working-directory=${checkout}`,
    ...setenv,
    'node',
    cli,
    'run',
  ]);
  // A loop that exited stays loaded while a session's unit wants it, and systemd-run refuses a loaded name (#698).
  if (started.exitCode !== 0) {
    await run($, ['systemctl', '--user', 'start', `tf-run-${name}.service`]);
  }
  if (passed.length > 0) {
    await run($, ['systemctl', '--user', 'unset-environment', ...passed.map(([key]) => key)]);
  }
  return claude;
}

// The repository as tf names it, read from git so the loop starts even when `tf state` doesn't answer (#724).
export async function originRepo($: EngineInterface, cwd: string) {
  const origin = await run($, ['git', 'remote', 'get-url', 'origin'], { cwd });
  return /github\.com[:/](?<name>.+?)(?:\.git)?$/.exec(origin.stdout.trim())?.groups?.name;
}

// Starts tf's loop for the repository unless one runs, and gives this session's Claude Code process, which `tf state`
// names so its answer says whether this session may write (#1281). tf's loop lets one session per repository write.
export async function startLoop($: EngineInterface, cli: string, checkout: string, repo: string) {
  return daemon($, cli, repo, checkout).catch(() => undefined);
}
