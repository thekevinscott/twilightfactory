// Each machine's last decision, for the live view of tf's system and the review site's state diagrams (#2533, #2706). Only shown: no machine reads it, and a
// restart refills it on the first ticks.
export type MachineKind = 'system' | 'train' | 'fix-train' | 'issue' | 'pull-request' | 'agent' | 'scheduled';

export interface MachineEntry {
  machine: MachineKind;
  id: string;
  state: string;
  input: unknown;
}

const entries = new Map<string, { entry: MachineEntry; json: string }>();
const listeners = new Set<(machines: MachineEntry[]) => void>();
let sending = false;

export const machineStates = () => [...entries.values()].map(({ entry }) => entry);

export const machineState = (machine: MachineKind, id: string | number) => entries.get(`${machine} ${id}`)?.entry;

// The decisions of one pass of ticks go out as one event.
const changed = () => {
  if (sending) {
    return;
  }
  sending = true;
  setImmediate(() => {
    sending = false;
    const machines = machineStates();
    for (const listener of listeners) {
      listener(machines);
    }
  });
};

export const decided = (machine: MachineKind, id: string | number, state: string, input: unknown) => {
  const key = `${machine} ${id}`;
  const entry = { machine, id: String(id), state, input };
  const json = JSON.stringify(entry);
  if (entries.get(key)?.json === json) {
    return;
  }
  entries.set(key, { entry, json });
  changed();
};

export const forget = (machine: MachineKind, id: string | number) => {
  if (entries.delete(`${machine} ${id}`)) {
    changed();
  }
};

export const forgetMachines = () => {
  entries.clear();
  changed();
};

export const forgetAll = (machine: MachineKind, keep: (id: string) => boolean) => {
  for (const { entry } of entries.values()) {
    if (entry.machine === machine && !keep(entry.id)) {
      forget(machine, entry.id);
    }
  }
};

// Sends the whole set at once, then again after each change; returns the unsubscribe.
export const followMachines = (listener: (machines: MachineEntry[]) => void) => {
  listeners.add(listener);
  listener(machineStates());
  return () => {
    listeners.delete(listener);
  };
};
