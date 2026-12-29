#!/bin/sh
# Runs the Claude plan tests on Node's own test runner and type stripping (Node 22.18+).
# Nothing here finds or runs the user's real `claude`: every test uses fake-claude/claude.
cd "$(dirname "$0")/../../../../.." || exit 1
exec node --no-warnings --import ./lib/ai/plans/claude/test/register.mjs --test --test-concurrency=1 "$@" lib/ai/plans/claude/test/*.test.ts
