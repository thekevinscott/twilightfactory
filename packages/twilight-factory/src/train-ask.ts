import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Beside the checkout's settings in .twilightfactory/, which is gitignored.
const DIR = '.twilightfactory';

// Kevin's ask, from the system tab, for the next train now (#2732). It is kept until a train takes it, or until it
// has nothing to start, so one made while the runners are full outlives a restart of the loop. Its second line holds
// the pull requests Kevin dropped on the new-train zone, when he picked some (#2872).
const askFile = (cwd: string) => path.join(cwd, DIR, 'train-now');

export const askForTrain = async (cwd: string, pulls: number[] = []) => {
  await mkdir(path.join(cwd, DIR), { recursive: true });
  // Written aside and renamed in, so a tick that sees the ask never reads it empty and starts every waiting one.
  const aside = `${askFile(cwd)}.${process.pid}`;
  await writeFile(aside, `${new Date().toISOString()}\n${pulls.join(',')}\n`);
  await rename(aside, askFile(cwd));
};

// The pull requests the ask picked; none means every waiting one.
export const askedPulls = (cwd: string) =>
  readFile(askFile(cwd), 'utf8').then(
    text => (text.split('\n')[1] ?? '').split(',').filter(Boolean).map(Number).filter(Number.isInteger),
    () => [],
  );

export const trainAsked = (cwd: string) =>
  readFile(askFile(cwd), 'utf8').then(
    () => true,
    () => false,
  );

export const dropTrainAsk = (cwd: string) => rm(askFile(cwd), { force: true });
