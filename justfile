set shell := ["bash", "-cu"]

default:
    @just --list

install:
    cd packages/test-proxy && pnpm install
    cd packages/state-machine && pnpm install
    cd packages/gh && pnpm install
    cd packages/tuicr && pnpm install && pnpm run fetch-binary
    cd packages/twilight-factory && pnpm install
    # lefthook's postinstall would install the hook itself; the next line does it explicitly.
    pnpm install --ignore-workspace --allow-build '!lefthook'
    node_modules/.bin/lefthook install --reset-hooks-path

lint:
    pnpm run lint

typecheck:
    pnpm run typecheck

build:
    pnpm run build

# Tests always run in the container; this is the run inside it.
[positional-arguments]
_test-host *args: build
    node_modules/.bin/vitest run --config tests/vitest.config.ts --root . "$@"

[positional-arguments]
test *args:
    just test-docker replay "$@"

# Run the tests in a container; in replay it has no network at all.
# network: replay (answers from each test's fixture), record (real network, JSON saved to tests/docker/recordings), live (real network).
[positional-arguments]
test-docker network="replay" *args:
    #!/usr/bin/env bash
    set -euo pipefail
    shift
    export NETWORK={{network}} HOST_UID=$(id -u) HOST_GID=$(id -g)
    export WORKTREE=$PWD
    # Compose defaults the project name to "docker" everywhere, so worktrees would tear down each other's containers.
    name=$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_-' '-' | sed 's/^[^a-z0-9]*//;s/-*$//')
    export COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-${name:-tests}}
    export REPOSITORY=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
    export CURTAINCALL=$(realpath node_modules/curtaincall)
    export EGRESS=internet
    [ "$NETWORK" != replay ] || export EGRESS=nowhere
    compose="docker compose -f tests/docker/compose.yaml"
    mkdir -p tests/docker/recordings
    trap '$compose down --volumes --remove-orphans >/dev/null 2>&1' EXIT
    $compose run --rm --build tests just _test-host "$@"
