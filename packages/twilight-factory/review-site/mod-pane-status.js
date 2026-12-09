// The mod pane's status text, as mod/hooks/status-row.tsx words it (#2103).

const TONES = { green: '🟢', blue: '🔵', orange: '🟠', red: '🔴' };

const STALE_MS = 3 * 60_000;
const RESTART_MS = 60_000;

const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const elapsed = ({ started, typical }) => {
  const seconds = (Date.now() - Date.parse(started ?? '')) / 1000;
  if (!(seconds >= 0)) {
    return '';
  }
  return typical && seconds < typical ? ` · ${clock(seconds)} / ~${clock(typical)}` : ` · ${clock(seconds)}`;
};

const label = main => {
  if (main.label !== undefined) {
    return [main.tone ? TONES[main.tone] : '', `${main.label}${main.running ? elapsed(main) : ''}`].filter(Boolean).join(' ');
  }
  const { state, running, fixing = [] } = main;
  if (state === 'STOP' && running) {
    return `🟢 tests running (${running})${elapsed(main)}`;
  }
  if (state === 'STOP' && fixing.length > 0) {
    return `🟠 fixing #${fixing.join(' #')}`;
  }
  if (state === 'STOP' && main.failing) {
    return '🔴 failing';
  }
  if (state === 'STOP') {
    return '🟢';
  }
  return state === 'GO' ? '🔵 tests due' : state;
};

const age = ms => (ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h`);

const ownWarnings = ({ warning, behind, builtAt }) => {
  const stale = Date.now() - Date.parse(builtAt ?? '');
  const old = stale >= STALE_MS ? [`stale: ${age(stale)} old`] : [];
  const lag = behind ? [`main is ${behind} commit${behind === 1 ? '' : 's'} behind origin/main`] : [];
  return [...old, ...lag, ...(warning ? [warning] : [])];
};

const status = snapshot => {
  const { main, error, restarting } = snapshot;
  const loop = restarting !== undefined && Date.now() - restarting < RESTART_MS ? ['tf restarting: its code changed'] : [];
  const state = error ?? [main ? label(main) : '⚪ checking', ...loop].join(' · ');
  const notes = snapshot.warnings?.map(({ text }) => text) ?? ownWarnings(snapshot);
  return [state, ...notes.map(text => `⚠ ${text}`)].join(' · ');
};

export const statusParts = snapshot => {
  const text = status(snapshot);
  const icon = /^\p{Emoji_Presentation}/u.exec(text)?.[0] ?? '';
  return { icon, text: text.slice(icon.length).trimStart() };
};
