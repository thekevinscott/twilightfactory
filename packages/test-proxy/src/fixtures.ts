import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Kind, parse } from 'graphql';

export const fixtureBase = (dir: string, url: string) => {
  const { host, pathname } = new URL(url);
  return path.join(dir, host, pathname);
};

// After the path's last segment: `#<operation>`, `?<query>`, `@<step>`, `~<ms>`, `.<status>`, each optional, in that order.
const FIXTURE_NAME = /^(?:#(?<operation>[^?@.~]+))?(?:\?(?<query>[^@~]*?))?(?:@(?<step>\d+))?(?:~(?<delay>\d+))?(?:\.(?<status>\d{3}))?\.json$/;

interface Graphql {
  name?: string;
  variables: [string, string][];
}

const firstOperationName = (query: string) => {
  try {
    return parse(query).definitions.find(definition => definition.kind === Kind.OPERATION_DEFINITION)?.name?.value;
  } catch {
    // An unparsable query has no operation name; its variables still match.
  }
};

const graphqlOperation = (body: string | undefined): Graphql | null => {
  try {
    const { query, operationName, variables } = JSON.parse(body ?? '');
    if (typeof query !== 'string') {
      return null;
    }
    const name = operationName ?? firstOperationName(query);
    const scalars = Object.entries(variables ?? {}).filter(([, value]) => value === null || typeof value !== 'object');
    return { name, variables: scalars.map(([key, value]) => [key, String(value)]) };
  } catch {
    return null;
  }
};

interface Candidate {
  file: string;
  key: string;
  rank: number;
  step?: number;
  status: number;
  delay: number;
}

const candidate = (file: string, name: string, graphql: Graphql | null, params: URLSearchParams): Candidate[] => {
  const parts = file.startsWith(name) ? FIXTURE_NAME.exec(file.slice(name.length))?.groups : undefined;
  if (!parts) {
    return [];
  }
  const { operation, query = '', step, delay, status } = parts;
  if (operation !== undefined && operation !== graphql?.name) {
    return [];
  }
  const wanted = [...new URLSearchParams(query)];
  if (wanted.some(([param, value]) => !params.getAll(param).includes(value))) {
    return [];
  }
  return [
    {
      file,
      key: `#${operation ?? ''}?${query}`,
      rank: (operation === undefined ? 0 : 1000) + wanted.length,
      step: step === undefined ? undefined : Number(step),
      status: status === undefined ? 200 : Number(status),
      delay: delay === undefined ? 0 : Number(delay),
    },
  ];
};

/**
 * `<path>.json` answers 200 and `<path>.<status>.json` that status; `000` never answers, and `~<ms>` answers after that many ms. `?<query>` narrows a file to requests carrying
 * those params (GraphQL variables count too), `#<operation>` to a GraphQL operation, and `@<n>` files answer in turn.
 * The most specific match wins; `calls` holds each sequence's position. A `<file>.delay.json` holds the ms to wait before answering.
 */
export const findFixture = (
  dir: string,
  url: string,
  { body, calls }: { body?: string; calls?: Map<string, number> } = {},
): { status: number; body: Buffer; headers: Record<string, string>; delay: number } | undefined => {
  const base = fixtureBase(dir, url);
  const parent = path.dirname(base);
  const name = path.basename(base);
  if (!existsSync(parent)) {
    return;
  }
  const graphql = graphqlOperation(body);
  const params = new URLSearchParams([...new URLSearchParams(new URL(url).search), ...(graphql?.variables ?? [])]);
  const files = readdirSync(parent).flatMap(file => candidate(file, name, graphql, params));
  const [best] = files.toSorted((a, b) => b.rank - a.rank || a.key.localeCompare(b.key));
  if (!best) {
    return;
  }
  const group = files.filter(({ key }) => key === best.key);
  const steps = group.filter(({ step }) => step !== undefined).toSorted((a, b) => (a.step ?? 0) - (b.step ?? 0));
  let chosen = group.toSorted((a, b) => Number(a.status !== 200) - Number(b.status !== 200))[0] ?? best;
  if (steps.length > 0) {
    const sequence = path.join(parent, name + best.key);
    const call = calls?.get(sequence) ?? 0;
    calls?.set(sequence, call + 1);
    chosen = steps[Math.min(call, steps.length - 1)] ?? best;
  }
  const headersFile = path.join(parent, chosen.file.replace(/\.json$/, '.headers.json'));
  const headers = existsSync(headersFile) ? (JSON.parse(readFileSync(headersFile, 'utf8')) as Record<string, string>) : {};
  const delayFile = path.join(parent, chosen.file.replace(/\.json$/, '.delay.json'));
  const delay = existsSync(delayFile) ? Number(JSON.parse(readFileSync(delayFile, 'utf8'))) : chosen.delay;
  return { status: chosen.status, body: readFileSync(path.join(parent, chosen.file)), headers, delay };
};
