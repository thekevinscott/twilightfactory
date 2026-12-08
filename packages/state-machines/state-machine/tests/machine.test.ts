import { expect, test } from 'vitest';
import { machine } from '../src/index.js';

const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await Promise.resolve();
    yield value;
  }
};

const collect = async <T>(states: AsyncIterable<T>) => {
  const seen: T[] = [];
  for await (const state of states) {
    seen.push(state);
  }
  return seen;
};

// An input whose values the test pushes by hand, so the order of changes is exact.
const pushed = <T>() => {
  const waiting: ((result: IteratorResult<T>) => void)[] = [];
  const queued: IteratorResult<T>[] = [];
  let returned = false;
  const settle = (result: IteratorResult<T>) => {
    const resolve = waiting.shift();
    if (resolve) {
      resolve(result);
    } else {
      queued.push(result);
    }
  };
  const iterable: AsyncIterable<T> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const result = queued.shift();
        return result
          ? Promise.resolve(result)
          : new Promise(resolve => {
              waiting.push(resolve);
            });
      },
      return: () => {
        returned = true;
        return Promise.resolve({ done: true, value: undefined });
      },
    }),
  };
  return {
    iterable,
    push: (value: T) => settle({ done: false, value }),
    end: () => settle({ done: true, value: undefined }),
    returned: () => returned,
  };
};

test('It emits the run of the first input state once every input has a value', async () => {
  const states = machine({ a: from(1), b: from('x') }, ({ a, b }) => `${a}${b}`);
  expect(await collect(states)).toEqual(['1x']);
});

test('It emits a new state each time an input changes', async () => {
  const left = pushed<number>();
  const right = pushed<number>();
  const states = machine({ a: left.iterable, b: right.iterable }, ({ a, b }) => a + b)[Symbol.asyncIterator]();

  left.push(1);
  right.push(10);
  expect(await states.next()).toEqual({ done: false, value: 11 });
  left.push(2);
  expect(await states.next()).toEqual({ done: false, value: 12 });
  right.push(20);
  expect(await states.next()).toEqual({ done: false, value: 22 });
  left.end();
  right.end();
  expect(await states.next()).toEqual({ done: true, value: undefined });
});

test('It does not run when an input yields the value it already had', async () => {
  let runs = 0;
  const states = machine({ a: from(1, 1, 2, 2) }, ({ a }) => {
    runs += 1;
    return a;
  });
  expect(await collect(states)).toEqual([1, 2]);
  expect(runs).toBe(2);
});

test('It keeps no state between runs: the run sees only the input state', async () => {
  const seen: unknown[] = [];
  const states = machine({ a: from(1, 2) }, (input, ...rest) => {
    seen.push([input, rest.length]);
    return input.a;
  });
  await collect(states);
  expect(seen).toEqual([
    [{ a: 1 }, 0],
    [{ a: 2 }, 0],
  ]);
});

test('It emits nothing while an input has no value yet', async () => {
  const states = machine({ a: from(1, 2), b: from<number>() }, ({ a, b }) => a + b);
  expect(await collect(states)).toEqual([]);
});

test('It stops its inputs when the consumer stops', async () => {
  const left = pushed<number>();
  const right = pushed<number>();
  left.push(1);
  right.push(2);
  const states = machine({ a: left.iterable, b: right.iterable }, ({ a, b }) => a + b);
  for await (const state of states) {
    expect(state).toBe(3);
    break;
  }
  expect([left.returned(), right.returned()]).toEqual([true, true]);
});

test('A machine is an input of another machine', async () => {
  const prefix = pushed<string>();
  prefix.push('n=');
  prefix.end();
  const twice = machine({ a: from(1, 2) }, ({ a }) => a * 2);
  const states = machine({ doubled: twice, label: prefix.iterable }, ({ doubled, label }) => `${label}${doubled}`);
  expect(await collect(states)).toEqual(['n=2', 'n=4']);
});
