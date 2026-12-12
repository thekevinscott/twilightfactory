# Train

These specs drive tf's loop, `tf run`, under `merge = "train"` from the outside (#2370). Each one builds a bare git
origin on disk and a folder of fixture GitHub responses, starts the loop against them, and checks what tf pushed to the
origin and which requests it sent. A spec moves the world on by pushing to the origin or rewriting a fixture, which is
what GitHub and other agents would do.

`train-loop.ts` holds the shared setup: the origin and tf's checkout, the fixture GitHub, and the running loop.
`shared-loop.ts` starts one loop for a whole file instead, and resets it between tests with `tf pause`, git and
`tf resume` (#3669).
