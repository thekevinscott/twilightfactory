import type { EngineInterface } from 'claude-code';

import { runJson } from './failure';
import { cliPath } from './format';
import type { Failure } from '../types';

// The pane reads tf's loop at /pane, the one read the review site's browser copy draws too, so the two can't drift
// (#2102, #2111). A part the loop couldn't read answers `{ error }`, so the others still draw.

type Part = 'state' | 'settings' | 'agents';

interface Init {
  timeoutMs?: number;
}

const partError = (part: unknown) =>
  typeof part === 'object' && part !== null && !Array.isArray(part) && Object.keys(part).join() === 'error'
    ? String((part as { error: unknown }).error)
    : undefined;

export async function readPane<T>(
  $: EngineInterface,
  key: Part,
  asking: string[] = [],
  init?: Init,
): Promise<{ value?: T; failure?: Failure; detail?: string }> {
  const { value, failure, detail } = await runJson<Partial<Record<Part, unknown>>>($, ['node', cliPath($.plugin.root), 'pane', '--json', ...asking], init);
  if (!value) {
    return { failure, detail };
  }
  const part = value[key];
  const error = part === undefined ? `tf's loop serves no ${key}` : partError(part);
  if (error !== undefined) {
    $.ui.log(`tf: crashed: tf pane --json: ${key}: ${error}`, { to: 'debug' });
    return { failure: 'crashed', detail: error };
  }
  return { value: part as T };
}
