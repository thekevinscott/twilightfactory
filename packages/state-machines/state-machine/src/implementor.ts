// Every state needs an entry, so a state added to a machine fails typecheck until it has actions (#779).
export type Implementor<State extends string, Action> = { readonly [S in State]: Action };
