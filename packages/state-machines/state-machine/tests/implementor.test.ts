import { expect, test } from "vitest";
import type { Implementor } from "../src/index.js";

type Light = "RED" | "GREEN";

test("An implementor maps every state of a machine to its actions", () => {
  const implementor: Implementor<Light, string[]> = { RED: ["stop"], GREEN: ["go"] };
  expect(implementor.GREEN).toEqual(["go"]);
});

test("An implementor that misses a state fails typecheck", () => {
  // @ts-expect-error GREEN has no actions.
  const missing: Implementor<Light, string[]> = { RED: ["stop"] };
  // @ts-expect-error BLUE is not a state of the machine.
  const extra: Implementor<Light, string[]> = { RED: ["stop"], GREEN: ["go"], BLUE: ["wait"] };
  expect([missing, extra]).toHaveLength(2);
});
