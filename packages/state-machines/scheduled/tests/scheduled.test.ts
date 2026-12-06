import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { latestFire, type ScheduledInput, type ScheduledStateFile, scheduledMachine, scheduledState } from "../src/index.js";

const now = Date.parse("2026-12-06T12:30:00Z");
const hourly = "0 * * * *";

const ran: ScheduledStateFile = { state: "complete", tries: 1, due: "2026-12-06T12:00:00.000Z" };

const base: ScheduledInput = {
  cron: hourly,
  stateFile: ran,
  finished: true,
  now,
};

test.each<[string, Partial<ScheduledInput>, string]>([
  ["an agent that never ran starts a run", { stateFile: undefined, finished: false }, "NEW_RUN"],
  ["a run that is not finished stays with the agent machine", { finished: false }, "AGENT"],
  ["an unfinished run stays with the agent machine even when the cron fired again", { stateFile: { ...ran, due: "2026-12-06T10:00:00.000Z" }, finished: false }, "AGENT"],
  ["a finished run waits for the next fire", {}, "WAIT"],
  ["a finished run whose cron fired since starts the next run", { stateFile: { ...ran, due: "2026-12-06T11:00:00.000Z" } }, "NEW_RUN"],
  ["fires missed while a run went on start one run, not one per fire", { stateFile: { ...ran, due: "2026-12-06T08:00:00.000Z" } }, "NEW_RUN"],
  ["a fire exactly now is due", { now: Date.parse("2026-12-06T13:00:00Z") }, "NEW_RUN"],
  ["a daily cron waits until the next day", { cron: "0 9 * * *", stateFile: { ...ran, due: "2026-12-06T09:00:00.000Z" } }, "WAIT"],
  ["a state file from before due was recorded starts a run", { stateFile: { state: "complete", tries: 1 } }, "NEW_RUN"],
])("It follows the design: %s", (_, input, state) => {
  expect(scheduledState({ ...base, ...input })).toBe(state);
});

test("It gives the fire a new run answers", () => {
  expect(latestFire(hourly, now)).toBe("2026-12-06T12:00:00.000Z");
});

test("It reads the sample agent's cron from agents/example/agent.json", () => {
  const config = JSON.parse(readFileSync(new URL("../../../../agents/example/agent.json", import.meta.url), "utf8")) as { cron: string };
  expect(scheduledState({ ...base, cron: config.cron, stateFile: undefined, finished: false })).toBe("NEW_RUN");
  expect(readFileSync(new URL("../../../../agents/example/system.md", import.meta.url), "utf8")).not.toBe("");
});

const once = async function* once<T>(value: T) {
  yield value;
};

test("It is a machine over async inputs", async () => {
  const seen: string[] = [];
  const states = scheduledMachine({
    cron: once(hourly),
    stateFile: once(base.stateFile),
    finished: once(true),
    now: once(now),
  });
  for await (const state of states) { seen.push(state); }
  expect(seen).toEqual(["WAIT"]);
});
