import * as gh from 'twilight-gh';
import { dropCheckoutCopy } from './agent-table.js';
import { forgetMachines } from './machine-states.js';

interface Pausable {
  cwd: string;
  // Stops the machines, settling once their runs in flight end.
  stop: () => Promise<void>;
  // Starts a fresh set of machines.
  start: () => void;
  // Forgets what the loop last printed, so a resumed loop prints its lines again.
  forgetPrinted: () => void;
}

// `tf pause` stops the loop's machines and drops what they hold: GitHub's answers, the checkout's copy of tf's files
// and the machines' last states. `tf resume` starts a fresh set on the same socket, so specs share one loop per file
// and reset it between tests (#3669).
export const pauseControl = ({ cwd, stop, start, forgetPrinted }: Pausable) => {
  let paused: Promise<void> | undefined;
  return {
    pause: async () => {
      paused ??= stop().then(async () => {
        await dropCheckoutCopy(cwd);
        gh.forgetAnswers();
        forgetMachines();
        forgetPrinted();
      });
      await paused;
      return { paused: true };
    },
    resume: async () => {
      if (paused !== undefined) {
        await paused;
        paused = undefined;
        start();
      }
      return { paused: false };
    },
  };
};
