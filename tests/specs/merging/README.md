# merging

Specs for how an agent's work reaches `main`: tf pushes its commits and opens the pull request, turns auto-merge on or leaves it to a train, builds trains, splits a failed one down to its culprit and hands the culprit back to its agent. If one of these fails, work could land untested or not land at all.

Each subfolder drives tf's loop, `tf run`, from outside against a bare git origin on disk and a folder of fixture GitHub answers, and checks what tf pushed and which requests it sent. Their READMEs say how.
