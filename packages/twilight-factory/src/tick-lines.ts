import { settles } from './settles.js';

const write = (line: string) => process.stdout.write(`${line}\n`);

// What `tf run --ticks` adds to the loop's output, so a spec can wait on an event rather than for a set time (#2757, #3681).
export const tickLines = (ticks: boolean) =>
  ticks
    ? {
        ticked: (machine: string, count: number) => write(`tick: ${machine} ${count}`),
        endWatched: (number: number) => write(`watching: agent end of pull request #${number}`),
      }
    : {};

export const tickServing = (ticks: boolean) => (ticks ? { serving: settles(count => write(`settled: ${count} state reads`)) } : {});
