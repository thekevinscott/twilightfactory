/** Specs for Implementor, the type that maps each state of a machine to the actions tf runs for it (#771, #779). */
import { expect, test } from 'vitest';
import type { Implementor } from '../src/index.js';

type Light = 'RED' | 'GREEN';

/** Each state carries its own list of actions, which tf runs when the machine returns that state. */
test.skip('An implementor maps every state of a machine to its actions', () => {
  const implementor: Implementor<Light, string[]> = { RED: ['stop'], GREEN: ['go'] };
  expect(implementor.GREEN).toEqual(['go']);
});

/** The type is the check: a state with no actions, or an action for a state the machine lacks, fails typecheck instead of failing at run time. */
test.skip('An implementor that misses a state fails typecheck', () => {
  // @ts-expect-error GREEN has no actions.
  const missing: Implementor<Light, string[]> = { RED: ['stop'] };
  // @ts-expect-error BLUE is not a state of the machine.
  const extra: Implementor<Light, string[]> = { RED: ['stop'], GREEN: ['go'], BLUE: ['wait'] };
  expect([missing, extra]).toHaveLength(2);
});
