import { expect, test } from 'vitest';
import { registerRedFixer } from '../../../../packages/twilight-factory/src/red-fixer.ts';

const registrations = () => {
  const requests: { definition: { model?: string } }[] = [];
  const pi = {
    events: {
      emit: (_: string, request: { definition: { model?: string }; result?: unknown }) => {
        requests.push(request);
        request.result = { ok: true, registration: { dispose: () => undefined } };
      },
      on: () => () => undefined,
    },
  } as unknown as Parameters<typeof registerRedFixer>[0];
  registerRedFixer(pi);
  return requests;
};

test('It registers the red fixer on Haiku', () => {
  const [request] = registrations();
  expect(request?.definition.model).toBe('claude-bridge/claude-haiku-5-5');
});
