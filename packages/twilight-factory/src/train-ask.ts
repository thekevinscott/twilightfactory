import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Beside the checkout's settings in .twilightfactory/, which is gitignored.
const DIR = '.twilightfactory';

// Kevin's ask, from the system tab, for the next train now (#2732). It is kept until a train takes it, or until it
// has nothing to start, so one made while the runners are full outlives a restart of the loop.
const askFile = (cwd: string) => path.join(cwd, DIR, 'train-now');

export const askForTrain = async (cwd: string) => {
  await mkdir(path.join(cwd, DIR), { recursive: true });
  await writeFile(askFile(cwd), `${new Date().toISOString()}\n`);
};

export const trainAsked = (cwd: string) =>
  readFile(askFile(cwd), 'utf8').then(
    () => true,
    () => false,
  );

export const dropTrainAsk = (cwd: string) => rm(askFile(cwd), { force: true });
