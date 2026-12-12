import * as gh from 'twilight-gh';
import { machineRunning, onRan } from './entity.js';

// Under `tf run --ticks`, a line each time the loop goes quiet: every GH watch has answered its first poll, no request
// or socket read is under way and no machine runs. It counts the state reads answered so far, so a spec waits on the
// quiet after its own read rather than for a set time (#3681).
export const settles = (print: (stateReads: number) => void) => {
  let serving = 0;
  let stateReads = 0;
  let endedSincePrint = false;
  let checking = false;
  const check = () => {
    endedSincePrint = true;
    if (checking) {
      return;
    }
    checking = true;
    // After the microtasks an end sets off, so work it starts counts as busy.
    setImmediate(() => {
      checking = false;
      if (endedSincePrint && serving === 0 && !machineRunning() && !gh.readingGitHub()) {
        endedSincePrint = false;
        print(stateReads);
      }
    });
  };
  gh.onReadEnd(check);
  onRan(check);
  return (pathname: string) => {
    serving += 1;
    return () => {
      serving -= 1;
      if (pathname === '/state') {
        stateReads += 1;
      }
      check();
    };
  };
};
