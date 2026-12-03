# twilight-state-machine

The generic state machine every tf machine builds on (#770). In the spirit of redux: inputs reduce to one input state, and each change to it runs the machine, which returns a string state such as `WAIT` or `START_AGENT`. The machine only decides. tf acts on the state it returns.

## API

```typescript
import { type Implementor, machine } from 'twilight-state-machine';

type State = 'WAIT' | 'START_AGENT';
const decide = ({ runs, head }: { runs: Run[]; head: string }): State => (/* ... */);

const states = machine({ runs, head }, decide);

const actions: Implementor<State, () => Promise<void>> = {
  WAIT: async () => {},
  START_AGENT: () => startAgent(),
};
for await (const state of states) { await actions[state](); }
```

### `machine(inputs, run)`

- `inputs` is an object of async iterables, usually async generators. Each key's latest value is that key in the input state.
- `run` is a pure function from the input state to a state. Nothing is stored between runs.
- It returns an async generator of states. It emits nothing until every input has yielded once.
- A value equal (`Object.is`) to the one before is not a change, so it doesn't run the machine.
- A machine is itself an async generator, so it can be an input of another machine.
- It ends when every input ends. A consumer that stops early (`break`) stops every input.

`InputState<I>` is the type `run` receives for inputs `I`.

### `Implementor<State, Action>`

A record from every state of a machine to its actions. A state with no entry, or an entry that is not a state, fails typecheck, so adding a state to a machine forces its implementor to handle it (#779).

`Action` is up to the implementor: a function, an array of functions, a description. Implementors live in tf's source (`packages/twilight-factory`), not in the machine packages, so the machines stay pure and testable without mocks.

## A machine package

Each machine lives in `packages/state-machines/<name>`, with its own `package.json`, tests, build and README. It depends on this package with `"twilight-state-machine": "link:../state-machine"` and exports:

- its state union, such as `type SystemState = 'WAIT' | 'START_AGENT'`;
- its pure decision function, from an input object to a state;
- optionally, the machine built from it with `machine(...)`.

Tests in `packages/state-machines/*/tests/` run in the repo's suite.

## Still here

`issueState`, `issueMachine` (#667) and `epicMachine` (#668) came over from `packages/machine` because tf uses them. They move out when their own packages replace them.
