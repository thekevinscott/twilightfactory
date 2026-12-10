export interface Run {
  words: string[];
  assigns: [string, string][];
  opaque?: boolean;
}
export function walk(script: string): { commands: Run[]; heredocs: string[] };
export function gitCall(words: string[]): { dirs: string[]; sub: string; rest: string[] } | undefined;
export function commitOptions(rest: string[]): { noVerify: boolean; all: boolean; values: [string, string | undefined][] };
export function runsGhOrPush(command: string): boolean;
export function runsTests(command: string): boolean;
export function skipsHook(command: string): boolean;
export function addsDependencyIn(command: string, root: string): boolean;
