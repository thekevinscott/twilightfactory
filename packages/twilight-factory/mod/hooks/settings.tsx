import { atom, read, update } from 'claude-code';
import type { EngineInterface, Register } from 'claude-code';

import { FAILED, runOk } from './failure';
import { cliPath } from './format';
import { readPane } from './pane-read';
import { PANE, resize, session, settingsRows } from './pane';
import type { Ui } from './pane';
import type { SettingsView } from '../types';

// Settings are kept apart from the status menu's actions (#959): a popover of this checkout's .twilightfactory/state.json,
// read and written through tf's CLI, one row per key, edited in place (#1004).

const settings = atom({ plugin: 'tf', key: 'settings' } as const, { open: false } as SettingsView, { shape: 'settings-1' });

const REFOCUS_MS = 50;

const NONE = 'No settings yet.';

const ESC_HINT = 'Esc close';

const inputKey = (key: string) => `setting-${key}`;

// A true-or-false setting is a toggle (#1084). Not `setting-` on, as left and right have no text to move through in it.
const ringKey = (key: string, value: unknown) => (typeof value === 'boolean' ? `settings-toggle-${key}` : inputKey(key));

const toggle = (on: boolean) => (on ? '━● on' : '◯━ off');

const shownValue = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

async function load($: EngineInterface) {
  const { value, failure } = await readPane<Record<string, unknown>>($, 'settings');
  await update($, settings, last => ({ open: last.open, ...(last.ringed ? { ringed: true as const } : {}), ...(value ? { values: value } : { failure }) }));
  await resize($);
  return value;
}

const RING_TRIES = 20;
const RING_RETRY_MS = 100;

// Claude Code skips the pane's own ui.focus hook for a focus the mod raises off a key, so the ring is recorded here.
// Under load the engine's own move on the popover's redraw can land first and deny ours, which left the ring off ⚙
// after Esc (#3184), so a denied ring is tried again until a key moves it or the popover opens or closes again.
function refocus($: EngineInterface, key: string, open: boolean, then?: () => Promise<unknown>) {
  const { keyMoves } = session;
  $.clock.after(REFOCUS_MS, async () => {
    session.ringed = key;
    for (let tries = 0; tries < RING_TRIES && session.keyMoves === keyMoves && (await settingsOpen($)) === open; tries += 1) {
      const { deny } = await $.ui.focus({ requestId: PANE, key }).catch((error: unknown) => ({ deny: String(error) }));
      if (deny === undefined) {
        session.ringed = key;
        break;
      }
      await $.clock.sleep(RING_RETRY_MS);
    }
    await then?.();
  });
}

// The values show once the ring is on the first, as keys typed before would go nowhere.
export async function openSettings($: EngineInterface) {
  await update($, settings, () => ({ open: true }));
  const values = await load($);
  const [first] = Object.entries(values ?? {});
  refocus($, first ? ringKey(...first) : 'settings-back', true, () => update($, settings, last => (last.open ? { ...last, ringed: true as const } : last)));
}

async function closeSettings($: EngineInterface) {
  await update($, settings, () => ({ open: false }));
  await resize($);
  refocus($, 'settings', false);
}

async function save($: EngineInterface, key: string, value: string) {
  const failure = await runOk($, ['node', cliPath($.plugin.root), 'set', key, value]);
  if (failure) {
    $.ui.toast(`tf: couldn't set ${key}: ${FAILED[failure]}`);
  }
  await load($);
}

export async function settingsOpen($: EngineInterface) {
  return (await read($, settings)).open;
}

// The key goes on unanswered after 50 ms, so closeSettings is not awaited.
export function settingsKeys(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if (!(await settingsOpen($))) {
      return next(e);
    }
    void closeSettings($);
    return {};
  });
}

const WIDTH = 48;

// Up and down walk the popover; left and right go to an input's text, and do nothing elsewhere in it.
export function settingsMove(keys: string[], ringed: string | undefined, key: 'up' | 'down' | 'left' | 'right') {
  const at = keys.indexOf(ringed ?? '');
  if (key === 'up') {
    return keys[Math.max(0, at - 1)];
  }
  return key === 'down' ? (keys[at + 1] ?? keys.at(-1)) : undefined;
}

export const isSettingInput = (ringed: string | undefined) => ringed?.startsWith('setting-') ?? false;

// A popover over the list under the settings button, as the status menu's is (#950): the rows beneath stay put. Its
// keys in order, for the ring.
export async function settingsPopover($: EngineInterface, { Box, Button, Input, Text }: Ui, columns: number) {
  const view = await read($, settings);
  if (!view.open) {
    return;
  }
  const { values, failure } = view;
  const entries = Object.entries(values ?? {});
  const width = Math.min(columns, WIDTH);
  // Padded to the popover's width, so it paints over the row beneath.
  const pad = (text: string) => text.padEnd(width - 2);
  const empty = failure ? <Text color="error">{pad(`tf ${FAILED[failure]}`)}</Text> : <Text dimColor={true}>{pad(values ? NONE : 'loading…')}</Text>;
  const element = (
    <Box position="absolute" top={1} right={0} width={width} flexDirection="column" borderStyle="round">
      <Button key="settings-back" plain={true} onPress={() => void closeSettings($)}>
        <Text dimColor={true}>{pad(ESC_HINT)}</Text>
      </Button>
      {entries.length === 0
        ? empty
        : entries.map(([key, value], index) =>
            typeof value === 'boolean' ? (
              // The key is padded so the row fills the popover and paints over the row beneath (#1452).
              <Box key={`row-${key}`} flexDirection="row">
                <Text>{key.padEnd(width - 2 - toggle(value).length)}</Text>
                <Button key={ringKey(key, value)} plain={true} onPress={() => void save($, key, String(!value))}>
                  <Text>{toggle(value)}</Text>
                </Button>
              </Box>
            ) : (
              // Claude Code marks a ringed Input only by its cursor, so its name is drawn here, reversed while ringed.
              <Box key={`row-${key}`} flexDirection="row">
                <Text inverse={session.ringed === inputKey(key)}>{key}</Text>
                <Input
                  key={inputKey(key)}
                  label=""
                  value={view.ringed ? shownValue(value) : ''}
                  submitLabel="save"
                  autoFocus={index === 0 ? true : undefined}
                  onSubmit={text => void save($, key, text)}
                />
              </Box>
            ),
          )}
    </Box>
  );
  return { element, keys: ['settings-back', ...entries.map(([key, value]) => ringKey(key, value))], rows: settingsRows(view) };
}
