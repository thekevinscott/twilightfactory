import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// tf's own build and the packages it links from the repo: what `after_pull` rebuilds (#464).
export const codeDirs = (): string[] => [
  path.dirname(fileURLToPath(import.meta.url)),
  path.dirname(fileURLToPath(import.meta.resolve('twilight-gh'))),
  path.dirname(fileURLToPath(import.meta.resolve('twilight-state-machine'))),
  path.dirname(fileURLToPath(import.meta.resolve('twilight-system-machine'))),
  path.dirname(fileURLToPath(import.meta.resolve('twilight-issue-machine'))),
  path.dirname(fileURLToPath(import.meta.resolve('twilight-agent-machine'))),
  path.dirname(fileURLToPath(import.meta.resolve('twilight-pull-request-machine'))),
];

// A hash of the code on disk now. Read again on each check, so nothing is kept but the version tf runs.
export const codeVersion = (): string => {
  const hash = createHash('sha256');
  for (const dir of codeDirs()) {
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.js'))
      .sort();
    for (const file of files) {
      hash.update(file);
      hash.update(readFileSync(path.join(dir, file)));
    }
  }
  return hash.digest('hex').slice(0, 16);
};

// The code on disk once it is whole: undefined while a build has emptied or removed one of the dirs.
export const builtVersion = (): string | undefined => {
  try {
    const whole = codeDirs().every(dir => readdirSync(dir, { recursive: true, encoding: 'utf8' }).some(file => file.endsWith('.js')));
    return whole ? codeVersion() : undefined;
  } catch {
    return undefined;
  }
};

// A reloaded module graph carries its version in its URLs (hot-reload.ts); the one tf started with reads it from disk.
export const loadedVersion: string = new URL(import.meta.url).searchParams.get('v') ?? codeVersion();

const SECOND = 1000;
// Checks in a row that must read the same new build: a rebuild writes for a while, so a build counts once it holds still.
const STILL = 3;

// Any rebuild, not only after_pull's: a local build to preview a change reloads too (#501).
export const watchCode = (onChange: () => void, every = SECOND) => {
  let last: string | undefined;
  let still = 0;
  const timer = setInterval(() => {
    const version = builtVersion();
    still = version !== undefined && version === last ? still + 1 : 1;
    last = version;
    if (version === undefined || version === loadedVersion || still < STILL) {
      return;
    }
    onChange();
  }, every);
  timer.unref();
  return () => clearInterval(timer);
};
