# state-machine tests

These specs cover [twilight-state-machine](../README.md), the generic engine every tf machine builds on. Its inputs are async iterables, it reruns its decision on each change, and it keeps no state of its own.

`machine.test.ts` drives the engine with inputs the spec pushes by hand, so the order of changes is exact. `implementor.test.ts` checks the `Implementor` type, which maps each state to its actions. Some of its checks are `@ts-expect-error` lines, so they fail at typecheck, not at run time. They are for agents' own use and never run in CI (#2361).
