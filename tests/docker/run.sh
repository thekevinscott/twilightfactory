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
# tf's compile cache and jiti's transform cache outlive the container, so a run's first tf launches start warm (#274).
# Made here, as the host user: a directory Docker makes for a bind mount belongs to root.
export TEST_CACHE=${TEST_CACHE:-$PWD/.cache/tests}
mkdir -p "$TEST_CACHE/xdg" "$TEST_CACHE/jiti"
trap '$compose down --volumes --remove-orphans >/dev/null 2>&1' EXIT
# The container has just from apt, so the runner needs none.
# CI builds the image once, from a layer cache, and names it in TF_TEST_IMAGE.
# Locally the tag is the Dockerfile's hash, shared by every worktree, and built only when missing:
# a rebuild with every layer cached still cost 40s to minutes per run (#1705).
if [ -z "${TF_TEST_IMAGE:-}" ]; then
  export TF_TEST_IMAGE=tf-tests:$(sha256sum tests/docker/Dockerfile | cut -c1-12)
  docker image inspect "$TF_TEST_IMAGE" >/dev/null 2>&1 || docker build -t "$TF_TEST_IMAGE" tests/docker
fi
$compose run --rm tests just _test-host "$@"
