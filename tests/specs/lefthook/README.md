# lefthook tests

Specs for the git hooks that lefthook installs: the pre-push check that refuses unsigned commits, its installer, and the Claude Code guard around the check script. Each spec builds a throwaway clone with a bare remote and runs the real hook scripts against it, with the user's git config turned off.
