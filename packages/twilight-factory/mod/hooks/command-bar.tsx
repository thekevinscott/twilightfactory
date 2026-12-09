import { epicAt, isExpanded, toggleEpic } from './epics';
import { startable } from './issue';
import { PANE, TITLE, drawnKey, resize, session } from './pane';
import type { Render$, Ui } from './pane';
import { rowOf } from './table';
import type { Snapshot } from '../types';

// What the ringed issue row offers its keys.
interface BarRow {
  startable: boolean;
  closable: boolean;
  asking: boolean;
  // The epic on the row, and whether it is open.
  epic: number | undefined;
  open: boolean;
}

interface Command {
  key: string;
  label: (row: BarRow) => string;
  shows: (row: BarRow) => boolean;
  // A click on it does what its key does, on the row the bar was drawn for.
  clickable?: true;
}

async function expandFromBar($: Render$, row: BarRow) {
  if (row.epic === undefined) {
    return;
  }
  await $.ui.open({ id: PANE, title: TITLE, rows: session.paneRows, focus: true }).catch(() => undefined);
  await toggleEpic($, row.epic);
  // The click rings the bar's button; the ring goes back to the epic's row.
  await $.ui.focus({ requestId: PANE, key: drawnKey(`#${row.epic}`) }).catch(() => undefined);
}

// The keys taken in keys.ts, one line each.
const COMMANDS: Command[] = [
  { key: 'a', label: () => 'start an agent', shows: row => row.startable },
  { key: 'x', label: () => 'close', shows: row => row.closable },
  { key: 'd', label: () => 'discuss', shows: row => row.asking },
  { key: 'e', label: row => (row.open ? 'collapse' : 'expand'), shows: row => row.epic !== undefined, clickable: true },
];

// Drawn before the pane has grown its row, the bar overflows the pane, which scrolls and drops the next arrow (#985).
let grown = false;

async function grow($: Render$) {
  await resize($);
  if (session.bar && !grown) {
    grown = true;
    $.ui.invalidate('ui.render');
  }
}

async function barRow($: Render$, shown: Snapshot, ringed: string | undefined): Promise<BarRow | undefined> {
  if (!ringed?.startsWith('#')) {
    return;
  }
  const epic = epicAt(shown.issues, ringed);
  const issue = [...shown.issues, ...shown.issues.flatMap(top => top.subIssues ?? [])].find(({ number }) => `#${number}` === rowOf(ringed));
  return {
    closable: issue?.state === 'open',
    asking: issue?.asking === true,
    startable: startable(shown.issues, Number(ringed.slice(1)), await $.agent.list()),
    epic,
    open: epic !== undefined && (await isExpanded($, epic)),
  };
}

export interface Shown {
  row: BarRow;
  commands: Command[];
}

// The commands for the issue row `ringed`, if it is one. The pane grows a row while the bar shows.
export async function ringedCommands($: Render$, shown: Snapshot, ringed: string | undefined): Promise<Shown | undefined> {
  const row = await barRow($, shown, ringed);
  const commands = row ? COMMANDS.filter(({ shows }) => shows(row)) : [];
  if (commands.length > 0 !== session.bar) {
    session.bar = commands.length > 0;
    grown = false;
    $.clock.after(0, () => void grow($).catch(() => undefined));
  }
  return row && grown && commands.length > 0 ? { row, commands } : undefined;
}

// The pane's bottom row while an issue row holds the ring (#978).
export function commandBar($: Render$, { Box, Button, Text }: Ui, bar: Shown | undefined) {
  if (!bar) {
    return null;
  }
  const { row, commands } = bar;
  return (
    <Box flexDirection="row" height={1} overflow="hidden">
      {commands.map(({ key, label, clickable }, index) => {
        const text = [
          <Text key="key" bold={true}>
            {key}
          </Text>,
          <Text key="label" dimColor={true}>{` ${label(row)}`}</Text>,
        ];
        return (
          <Box key={key} flexDirection="row">
            {index > 0 ? <Text>{'  '}</Text> : null}
            {clickable ? (
              <Button key={`bar:${key}`} plain={true} onPress={() => expandFromBar($, row)}>
                {text}
              </Button>
            ) : (
              text
            )}
          </Box>
        );
      })}
    </Box>
  );
}
