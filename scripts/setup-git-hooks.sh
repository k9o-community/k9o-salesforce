#!/usr/bin/env sh
# scripts/setup-git-hooks.sh -- auto-arm the repo pre-push guard.
#
# The hooks in .githooks/ only take effect where core.hooksPath points at
# .githooks (.git/hooks is per-clone, not version-controlled). This script
# sets that automatically: invoked by the root package.json
# "prepare" lifecycle script, so every `bun install` / `npm install`
# self-arms every hook in .githooks/, commit-msg and pre-push alike.
#
# Contract: MUST be non-fatal (never break an install) and a no-op outside
# a git work tree.
set -u

# No-op when not inside a git work tree (tarball installs, CI image builds).
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  exit 0
fi

# Repo convention: hooks live at <repo-top>/.githooks. A relative
# core.hooksPath is resolved at hook time relative to the working-tree top.
desired=".githooks"
current=$(git config --get core.hooksPath 2>/dev/null || true)

if [ "$current" = "$desired" ]; then
  exit 0
fi

if git config core.hooksPath "$desired" >/dev/null 2>&1; then
  if [ -n "$current" ]; then
    echo "[setup-git-hooks] core.hooksPath: '$current' -> '$desired' (hooks armed)"
  else
    echo "[setup-git-hooks] core.hooksPath -> '$desired' (hooks armed)"
  fi
else
  echo "[setup-git-hooks] WARN: could not set core.hooksPath (non-fatal)." >&2
  echo "[setup-git-hooks]       arm the hooks manually: git config core.hooksPath .githooks" >&2
fi

exit 0
