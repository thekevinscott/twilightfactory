# twilight-machine

A generic state machine, in the spirit of redux. Inputs produce an input state. Whenever it changes, the machine runs a pure function of it and emits the result. Nothing is stored between runs.

```typescript
import { machine } from 'twilight-machine';

const states = machine({ runs, head }, ({ runs, head }) => decide(runs, head));
for await (const state of states) { act(state); }
```

- Each input is an async iterable, usually an async generator, named by its key. Its latest value is that key in the input state.
- The machine emits nothing until every input has yielded once.
- A value equal (`Object.is`) to the one before is not a change, so it doesn't run the machine.
- The machine is itself an async generator, so a machine is an input of another machine.
- It ends when every input ends. A consumer that stops early (`break`) stops every input.

The issue machine (`issueMachine`, `issueState`, #667) and the epic machine (`epicMachine`, #668) are built on it. The other tf machines (agents) are meant to follow (#664).
