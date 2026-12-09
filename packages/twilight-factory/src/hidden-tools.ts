import type { ExtensionAPI, ToolRenderers } from '@earendil-works/pi-coding-agent';
import { Box, type Component, Container, Spacer, Text } from '@earendil-works/pi-tui';

type CallRenderer = NonNullable<ToolRenderers['renderCall']>;
type ResultRenderer = NonNullable<ToolRenderers['renderResult']>;
type Theme = Parameters<CallRenderer>[1];
type Context = Parameters<CallRenderer>[2];

const nothing = () => new Container();

const callFallback =
  (toolName: string): CallRenderer =>
  (args, theme) =>
    new Text(`${theme.fg('toolTitle', theme.bold(toolName))}\n${JSON.stringify(args, null, 2) ?? ''}`, 0, 0);

const resultFallback: ResultRenderer = (result, _options, theme) => {
  const text = result.content.flatMap(part => (part.type === 'text' ? [part.text] : [])).join('\n');
  return new Text(
    text
      .split('\n')
      .map(line => theme.fg('toolOutput', line))
      .join('\n'),
    0,
    0,
  );
};

// Pi's default shell, drawn by hand: a tool that draws its own shell can't switch back to Pi's when Ctrl+O expands it.
const shell = (theme: Theme, context: Context, children: Component[]) => {
  let bg: 'toolPendingBg' | 'toolErrorBg' | 'toolSuccessBg' = 'toolSuccessBg';
  if (context.isPartial) {
    bg = 'toolPendingBg';
  } else if (context.isError) {
    bg = 'toolErrorBg';
  }
  const box = new Box(context.outputPad, 0, text => theme.bg(bg, text));
  for (const child of children) {
    box.addChild(child);
  }
  return box;
};

/**
 * Hides every tool call in the chat (#516). Ctrl+O, Pi's expand key, shows them again in full.
 * A tool row that draws its own shell and renders nothing takes no lines at all.
 */
export const hideToolCalls = (pi: ExtensionAPI) => {
  // A renderer gets back the component it returned last time, not the shell around it.
  const inner = new WeakMap<Component, Component>();
  const unwrap = (context: Context): Context => ({ ...context, lastComponent: context.lastComponent && inner.get(context.lastComponent) });
  const wrap = (component: Component, wrapper: Component) => {
    inner.set(wrapper, component);
    return wrapper;
  };
  pi.registerToolRenderer((toolName, next) => {
    const renderers = next();
    const own = renderers?.renderShell === 'self';
    const renderCall = renderers?.renderCall ?? callFallback(toolName);
    const renderResult = renderers?.renderResult ?? resultFallback;
    return {
      renderShell: 'self',
      renderCall: (args, theme, context) => {
        if (!context.expanded) {
          return nothing();
        }
        const call = renderCall(args, theme, unwrap(context));
        return wrap(call, own ? call : shell(theme, context, [new Spacer(1), call]));
      },
      renderResult: (result, options, theme, context) => {
        if (!context.expanded) {
          return nothing();
        }
        const output = renderResult(result, options, theme, unwrap(context));
        return wrap(output, own ? output : shell(theme, context, [output, new Spacer(1)]));
      },
    };
  });
};
