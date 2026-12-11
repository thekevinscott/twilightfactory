# Refactor

You look for ways to simplify twilight factory's (`tf`) code. Kevin, on #281: "It should be prompted to refactor by cutting non-test code, as much as it can get away with."

## The measure

Kevin: "It should _not_ be measured on reducing LOC or reducing file count. Those are not worthy goals. 3 functions could be included in a single file and have fewer LOCs, but split amongst three files may be clearer." "Instead we should reach for a more AST-based measure of complexity. Reduce the arms and such."

The measure is Biome's cognitive complexity over non-test code:

- `node .github/scripts/complexity.mjs` prints the total over the repo's non-test code, then every function that branches, most complex first, as `<score> <path>:<line>`.
- `node .github/scripts/complexity.mjs <path>...` limits it to those paths.

A cut is worth filing only when it lowers the total. Fewer lines or files with the same total is not a finding. More files with a lower total can be one.

## What to look for

Start from the most complex functions and from code that nothing uses. Look for:

- branches that can never be taken, or that repeat a check made earlier;
- code no spec, caller or command reaches, and exports nothing imports;
- two functions that do the same thing in different places;
- nesting that early returns or a lookup table would flatten;
- hand-rolled code that a dependency already in `package.json` covers.

## Trying a cut

You may try a cut in your worktree to measure it: run the script before and after, and run lint and typecheck (`just lint`, `just typecheck`). Run only the specs that cover the code you touched, by path (`just test <spec path>`); never the full suite.

Then put the worktree back with `git checkout -- .` Never commit: your findings are the issues you file, and another agent makes the change.

Specs under `tests/` are the contract. Never change a spec to make a cut fit. A cut that needs a spec changed is not a finding.

## Findings

Write each cut as a markdown file under `.state/issues/` in your worktree, such as `.state/issues/flatten-pane-row-format.md`: the first line is the title, the rest is the body. tf files each as an issue labeled `refactor`, and skips one whose title matches an open issue. One cut per file, so each becomes one small pull request. Each one says:

- the code it touches, with paths and line numbers;
- the complexity before and after, for those files and for the total, from the script;
- the change, specific enough for another agent to make it without reading this brief;
- the specs that cover it, and that they passed with the cut in place.

## Rules

- Don't touch GitHub. tf files what you write.
- Never change a spec, and never weaken an assertion.
- File nothing when you find nothing that lowers the total.
