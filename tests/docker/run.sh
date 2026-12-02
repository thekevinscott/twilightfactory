#!/usr/bin/env bash
# Runs the tests in a container; in replay it has no network at all.
# Usage: tests/docker/run.sh <network> [vitest args...]
# network: replay (answers from each test's fixture), record (real network, JSON saved to tests/docker/recordings), live (real network).
set -euo pipefail
export NETWORK=$1
shift
export HOST_UID=$(id -u) HOST_GID=$(id -g)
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
# The container has just from apt, so the runner needs none.
# CI builds the image once, from a layer cache, and names it in TF_TEST_IMAGE.
build=--build
[ -z "${TF_TEST_IMAGE:-}" ] || build=
$compose run --rm $build tests just _test-host "$@"
