import type * as gh from 'twilight-gh';
import { timing } from './config.js';
import { type MainInputs, mainInputs } from './current-state.js';

interface Hooks {
  stopped: () => boolean;
  changed: () => void;
}

// Main's one GH, which reruns main and the state read on each change (#1390); a new sign-in or repo gets a new one.
export const mainSources = (cwd: string, clientFor: (token: string) => ReturnType<typeof gh.client>, { stopped, changed }: Hooks) => {
  let mainSource: { client: ReturnType<typeof gh.client>; repo: string; inputs: Promise<MainInputs> } | undefined;
  const inputsFor = (token: string, repo: string) => {
    const client = clientFor(token);
    if (mainSource?.client === client && mainSource.repo === repo) {
      return mainSource.inputs;
    }
    void mainSource?.inputs.then(
      old => old.stop(),
      () => undefined,
    );
    const inputs = timing(cwd).then(({ watch }) => {
      if (stopped()) {
        throw new Error('tf stopped');
      }
      return mainInputs(client, repo, watch, changed);
    });
    inputs.catch(() => {
      if (mainSource?.inputs === inputs) {
        mainSource = undefined;
      }
    });
    mainSource = { client, repo, inputs };
    return inputs;
  };
  const stop = () => {
    void mainSource?.inputs.then(
      old => old.stop(),
      () => undefined,
    );
    mainSource = undefined;
  };
  return { inputsFor, stop };
};
