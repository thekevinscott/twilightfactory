set shell := ["bash", "-cu"]

default:
    @just --list

install:
    cd packages/test-proxy && pnpm install
    cd packages/main-state-machine && pnpm install
    cd packages/state-machines/state-machine && pnpm install
    cd packages/state-machines/agent && pnpm install
    cd packages/state-machines/issue && pnpm install
    cd packages/state-machines/pull-request && pnpm install
    cd packages/state-machines/system && pnpm install
    cd packages/gh && pnpm install
    cd packages/twilight-factory && pnpm install
    pnpm install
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

# Run the tests in a container; see tests/docker/run.sh for the network modes.
[positional-arguments]
test-docker network="replay" *args:
    shift; tests/docker/run.sh {{network}} "$@"
