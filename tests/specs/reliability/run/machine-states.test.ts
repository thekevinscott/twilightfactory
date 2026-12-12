/**
 * tf's loop streams every state machine's current state, and the inputs it decided from, as server-sent events on
 * `/api/machines`: the whole set on connect, and again after each tick that changes it. A live view of tf's system as
 * state diagrams draws from it (#2533). The spec reads the stream the way a browser does, through `tf review-server`.
 */
import { beforeAll, expect, test } from 'vitest';
import { freeReviewPort, serveReview } from '../../../review-server.ts';

interface Machine {
  machine: string;
  id: string;
  state: string;
  input: Record<string, unknown>;
}

// Reads events off the stream until one holds every machine `wanted` names, or the stream ends.
const followUntil = async (url: string, wanted: (machines: Machine[]) => boolean) => {
  const answer = await fetch(url, { signal: AbortSignal.timeout(25_000) });
  const type = answer.headers.get('content-type');
  const reader = answer.body?.getReader();
  if (!(reader && type?.includes('text/event-stream'))) {
    return { type, first: undefined, last: undefined };
  }
  const decoder = new TextDecoder();
  let buffered = '';
  const seen: Machine[][] = [];
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    buffered += decoder.decode(read.value, { stream: true });
    const events = buffered.split('\n\n');
    buffered = events.pop() ?? '';
    for (const event of events) {
      const data = event
        .split('\n')
        .filter(line => line.startsWith('data: '))
        .map(line => line.slice('data: '.length))
        .join('\n');
      const { machines } = JSON.parse(data) as { machines: Machine[] };
      seen.push(machines);
      if (wanted(machines)) {
        await reader.cancel();
        return { type, first: seen[0], last: machines };
      }
    }
  }
  return { type, first: seen[0], last: seen.at(-1) };
};

let site: string;
beforeAll(async () => {
  const cwd = gitRepo();
  freeReviewPort(cwd);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('machine-states/repo', log), GH_TOKEN: 'gho_machine_states' });
  site = (await serveReview(cwd, env)).replace(/k\/[0-9a-f]+\/$/, '');
});

const named = (machines: Machine[], machine: string, id: string) => machines.find(each => each.machine === machine && each.id === id);

/** On connect the stream sends the whole system at once, then again as ticks decide: main's system machine, each issue's and each pull request's machine, each with its state and inputs (#2533). */
test.skip("tf's loop streams every machine's state and inputs over /api/machines", async () => {
  const { type, first, last } = await followUntil(
    `${site}api/machines`,
    each => named(each, 'system', 'main') !== undefined && named(each, 'issue', '55') !== undefined && named(each, 'pull-request', '101') !== undefined,
  );

  expect(type).toContain('text/event-stream');
  expect(first).toBeInstanceOf(Array);
  const machines = last ?? [];
  expect(named(machines, 'system', 'main')).toMatchObject({ state: 'STOP', input: { lastRun: { id: 2 } } });
  expect(named(machines, 'issue', '55')).toMatchObject({ state: 'WAIT', input: { issue: 'open', labels: ['red'] } });
  expect(named(machines, 'pull-request', '101')).toMatchObject({ state: expect.any(String), input: { conflicted: expect.any(Boolean) } });
}, 30_000);

/** The review site's state diagram reads one machine on `/api/machine`. It answers from the same record the stream sends, so a diagram and the live view never disagree on a machine's state or inputs, and tf keeps one copy of them (#2706). */
test.skip('/api/machine answers the state and inputs /api/machines streams', async () => {
  const { last } = await followUntil(
    `${site}api/machines`,
    each => named(each, 'issue', '55') !== undefined && named(each, 'pull-request', '101') !== undefined,
  );
  const issue = await (await fetch(`${site}api/machine?number=55`)).json();
  const pull = await (await fetch(`${site}api/machine?kind=pull-request&number=101`)).json();

  const streamed = last ?? [];
  expect({ state: issue.state, inputs: issue.inputs }).toEqual({ state: named(streamed, 'issue', '55')?.state, inputs: named(streamed, 'issue', '55')?.input });
  expect({ state: pull.state, inputs: pull.inputs }).toEqual({
    state: named(streamed, 'pull-request', '101')?.state,
    inputs: named(streamed, 'pull-request', '101')?.input,
  });
}, 30_000);
