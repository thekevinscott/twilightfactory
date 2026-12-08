import type { ExtensionAPI, ExtensionContext, SessionStartEvent } from '@earendil-works/pi-coding-agent';

// Swallows every call, and every property is another such stand-in, so `ctx.ui.theme.fg(...)` is a no-op too.
const quiet: unknown = new Proxy(() => undefined, {
  get: () => quiet,
  apply: () => undefined,
});

const guard = (ctx: ExtensionContext) => {
  const { cwd } = ctx;
  let live = true;
  const guarded = new Proxy(ctx, {
    get: (target, prop) => {
      if (live) {
        return Reflect.get(target, prop, target);
      }
      if (prop === 'cwd') {
        return cwd;
      }
      if (prop === 'hasUI') {
        return false;
      }
      if (prop === 'isIdle') {
        return () => false;
      }
      return quiet;
    },
  });
  return {
    ctx: guarded,
    end: () => {
      live = false;
    },
  };
};

// Pi throws on any use of a ctx once a reload has replaced the extension (#464). Work the old extension
// still has in flight (a refresh, a poll) can finish after that, so once the session shuts down the ctx
// the handler got turns quiet instead: the screen belongs to the reloaded extension by then.
export const liveContext = (pi: ExtensionAPI, handler: (event: SessionStartEvent, ctx: ExtensionContext) => Promise<void>) => {
  let end: () => void = () => undefined;
  pi.on('session_shutdown', () => {
    end();
  });
  return (event: SessionStartEvent, ctx: ExtensionContext) => {
    const guarded = guard(ctx);
    ({ end } = guarded);
    return handler(event, guarded.ctx);
  };
};
