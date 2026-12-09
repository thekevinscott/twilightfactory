import { expect, test } from 'vitest';
import { waterfall } from '../../../../packages/twilight-factory/src/model-waterfall.ts';

const MODELS = ['openai/codex-astra', 'anthropic/claude-opus-5-5', 'local/qwen'];

class OutOfTokens extends Error {}
const cannotRun = (error: unknown) => error instanceof OutOfTokens;

// Starts an agent on each model; the ones listed in `down` can't run.
const starter = (down: string[]) => {
  const tried: string[] = [];
  const start = async (model: string) => {
    tried.push(model);
    if (down.includes(model)) {
      throw new OutOfTokens(`${model}: out of tokens`);
    }
    return `agent on ${model}`;
  };
  return { tried, start };
};

test('It starts the agent on the first model when that one runs', async () => {
  const { tried, start } = starter([]);
  expect(await waterfall(MODELS, start, cannotRun)).toEqual({ model: 'openai/codex-astra', result: 'agent on openai/codex-astra' });
  expect(tried).toEqual(['openai/codex-astra']);
});

test("It falls back down the list while a model can't run", async () => {
  const { tried, start } = starter(['openai/codex-astra', 'anthropic/claude-opus-5-5']);
  expect(await waterfall(MODELS, start, cannotRun)).toEqual({ model: 'local/qwen', result: 'agent on local/qwen' });
  expect(tried).toEqual(MODELS);
});

test("It stops on a failure that isn't the model being unable to run", async () => {
  const tried: string[] = [];
  const start = async (model: string) => {
    tried.push(model);
    throw new Error('worktree missing');
  };
  await expect(waterfall(MODELS, start, cannotRun)).rejects.toThrow('worktree missing');
  expect(tried).toEqual(['openai/codex-astra']);
});

test('It names every model it tried when none can run', async () => {
  const { start } = starter(MODELS);
  await expect(waterfall(MODELS, start, cannotRun)).rejects.toThrow(
    'no model could run: openai/codex-astra: out of tokens; anthropic/claude-opus-5-5: out of tokens; local/qwen: out of tokens',
  );
});

test('It tries the list from the top on every start, keeping nothing between them', async () => {
  const down = ['openai/codex-astra'];
  const { tried, start } = starter(down);
  expect((await waterfall(MODELS, start, cannotRun)).model).toBe('anthropic/claude-opus-5-5');
  down.length = 0;
  expect((await waterfall(MODELS, start, cannotRun)).model).toBe('openai/codex-astra');
  expect(tried).toEqual(['openai/codex-astra', 'anthropic/claude-opus-5-5', 'openai/codex-astra']);
});
