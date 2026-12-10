# Delivery

These specs drive tf's loop, `tf run`, from the outside, to check how an agent's commits reach GitHub (#2370). Each one
builds a bare git origin and tf's checkout on disk, a worktree holding the agent's commits and its state file, and a
folder of fixture GitHub responses. It starts the loop and checks what tf pushed to the origin, which pull requests it
opened or edited, and what it left in the worktree.

`delivery-loop.ts` holds the shared setup on top of `../train/train-loop.ts`: the issue, the worktree, the fixture
pull requests and helpers that read the requests tf sent.
