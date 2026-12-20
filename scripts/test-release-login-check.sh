#!/usr/bin/env bash
# Test runner for the parts of scripts/release-login-check.mjs that need no browser and no server.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node --test "$script_dir/release-login-check.test.mjs"
