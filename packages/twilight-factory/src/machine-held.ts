// The last state each pull request's and agent's machine returned, with the inputs it read, for the review site's state
// diagrams only (#2705). Nothing in tf decides on it, and a restart only empties it until the next tick.
const held = new Map<string, { state: string; inputs: object }>();

export const holdMachine = (key: string, state: string, inputs: object) => {
  held.set(key, { state, inputs });
};

export const heldMachine = (key: string) => held.get(key);

export const pullRequestKey = (number: number) => `pull-request ${number}`;

export const agentKey = (stateFile: string, number: number | undefined) => `agent ${stateFile} ${number}`;
