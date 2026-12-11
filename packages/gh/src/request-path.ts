import { AsyncLocalStorage } from 'node:async_hooks';

export interface Sent {
  method?: string;
  url?: string;
  query?: unknown;
}

export const isWrite = ({ method, url, query }: Sent) =>
  url === '/graphql' ? typeof query === 'string' && /^\s*mutation\b/.test(query) : method !== 'GET' && method !== 'HEAD';

// Which path a request came by, so the test proxy can refuse any that bypass this client or read off the event path (#1396).
export const PATH_HEADER = 'x-tf-path';

export type RequestPath = 'event' | 'write' | 'read';

// The caller of the event path's requests, which the call log names (#2954); `false` outside it.
const events = new AsyncLocalStorage<string | false>();

// Requests sent while `read` runs are a subscription's poll or a webhook's follow-up.
export const asEvent = <T>(read: () => T, caller = 'event'): T => events.run(caller, read);

// Listeners a poll calls are not part of it: their own requests are plain reads.
export const outsideEvent = <T>(listener: () => T): T => events.run(false, listener);

export const callerOf = (): string => events.getStore() || 'read';

export const pathOf = (sent: Sent): RequestPath => {
  if (isWrite(sent)) {
    return 'write';
  }
  return events.getStore() ? 'event' : 'read';
};
