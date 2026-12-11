export type Inputs = Record<string, AsyncIterable<unknown>>;

export type InputState<I extends Inputs> = { [K in keyof I]: I[K] extends AsyncIterable<infer V> ? V : never };

interface Step<I extends Inputs> {
  key: keyof I;
  result: IteratorResult<unknown>;
}

export const machine = async function* machine<I extends Inputs, S>(inputs: I, run: (input: InputState<I>) => S): AsyncGenerator<S, void, undefined> {
  const keys: (keyof I)[] = Object.keys(inputs);
  const iterators = new Map(keys.map(key => [key, inputs[key]![Symbol.asyncIterator]()]));
  const next = (key: keyof I): Promise<Step<I>> =>
    iterators
      .get(key)!
      .next()
      .then(result => ({ key, result }));
  const pending = new Map(keys.map(key => [key, next(key)]));
  const input: Partial<Record<keyof I, unknown>> = {};
  try {
    while (pending.size > 0) {
      const { key, result } = await Promise.race(pending.values());
      if (result.done) {
        pending.delete(key);
        iterators.delete(key);
        continue;
      }
      pending.set(key, next(key));
      if (key in input && Object.is(input[key], result.value)) {
        continue;
      }
      input[key] = result.value;
      if (keys.every(name => name in input)) {
        yield run({ ...input } as InputState<I>);
      }
    }
  } finally {
    // Not awaited: an async generator queues return() behind its pending next(), which may never settle.
    for (const step of pending.values()) {
      step.catch(() => undefined);
    }
    for (const iterator of iterators.values()) {
      iterator.return?.()?.catch(() => undefined);
    }
  }
};
