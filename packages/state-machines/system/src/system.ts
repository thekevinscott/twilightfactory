import { machine } from 'twilight-state-machine';

export type SystemState = 'GO' | 'STOP' | 'FIX';

// The last `tests.yml` run on `main`, as `gh run list --json status,conclusion,createdAt,headSha` gives it.
export interface Run {
  status: string;
  conclusion: string;
  createdAt: string;
  headSha: string;
}

export interface SystemInput {
  lastRun: Run | null;
  head: string;
  // Main's head has the same tree as the latest merged fix, and that fix's own tests.yml run passed (#498).
  fixPassed: boolean;
  // The newest completed run on main, when it failed; null when it passed or there is none.
  failed: Run | null;
  // A fixer's issue is open, so the next one waits for its fix to land (#2464).
  fixing: boolean;
  // A fixer's issue, open or closed, already names the failed run's commit.
  filed: boolean;
}

export type SystemInputs = { [K in keyof SystemInput]: AsyncIterable<SystemInput[K]> };

const dispatch = ({ lastRun, head, fixPassed }: SystemInput): SystemState => {
  if (lastRun === null) {
    return 'GO';
  }
  if (lastRun.status !== 'completed' || lastRun.headSha === head) {
    return 'STOP';
  }
  // GitHub reports a job timeout as `cancelled`, so anything but success is red.
  return lastRun.conclusion !== 'success' && fixPassed ? 'STOP' : 'GO';
};

export const systemState = (input: SystemInput): SystemState => {
  const state = dispatch(input);
  if (state === 'GO') {
    return state;
  }
  return input.failed !== null && !input.fixing && !input.filed ? 'FIX' : 'STOP';
};

export const systemMachine = (inputs: SystemInputs): AsyncGenerator<SystemState, void, undefined> => machine(inputs, systemState);
