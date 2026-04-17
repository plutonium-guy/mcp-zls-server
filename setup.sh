#!/usr/bin/env bash
# One-shot setup for zls-mcp-server.
#
# Does:
#   1. Checks Node.js (>= 20).
#   2. Builds ZLS (../) via `zig build -Doptimize=ReleaseSafe` if zig-out/bin/zls
#      is missing. If `zig` is not on PATH, errors with a clear message.
#   3. Runs `npm install` and `npm run build` inside this directory.
#   4. Prints ready-to-paste registration snippets for Claude Code and Claude Desktop.
#
# Usage:
#   bash setup.sh                 # full setup
#   bash setup.sh --skip-zls      # skip ZLS build (use system zls)
#   bash setup.sh --register      # also run `claude mcp add zig ...` automatically
#   bash setup.sh --help

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

SKIP_ZLS=0
REGISTER=0
for arg in "$@"; do
  case "$arg" in
    --skip-zls) SKIP_ZLS=1 ;;
    --register) REGISTER=1 ;;
    --help|-h)
      sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

step() { printf "\n\033[1;34m==> %s\033[0m\n" "$*"; }
ok()   { printf "    \033[32m✓\033[0m %s\n" "$*"; }
warn() { printf "    \033[33m!\033[0m %s\n" "$*"; }
die()  { printf "    \033[31m✗\033[0m %s\n" "$*" >&2; exit 1; }

# 1. Node.js
step "Checking Node.js"
if ! command -v node >/dev/null 2>&1; then
  die "node not found. Install Node.js >= 20 (https://nodejs.org)."
fi
NODE_MAJOR=$(node -e 'process.stdout.write(String(process.versions.node.split(".")[0]))')
if [[ "$NODE_MAJOR" -lt 20 ]]; then
  die "node >= 20 required (have $(node --version))."
fi
ok "node $(node --version)"

# 2. ZLS
if [[ $SKIP_ZLS -eq 0 ]]; then
  if [[ -f "$REPO_ROOT/build.zig" ]]; then
    step "Building ZLS ($REPO_ROOT)"
    if [[ -x "$REPO_ROOT/zig-out/bin/zls" ]]; then
      ok "zig-out/bin/zls already built"
    else
      if ! command -v zig >/dev/null 2>&1; then
        die "zig not found. Install zig >= 0.16.0 (https://ziglang.org/download) or re-run with --skip-zls if you already have a zls binary on PATH."
      fi
      ZIG_VER=$(zig version)
      ok "using zig $ZIG_VER"
      ( cd "$REPO_ROOT" && zig build -Doptimize=ReleaseSafe )
      ok "built $REPO_ROOT/zig-out/bin/zls"
    fi
  else
    step "Locating ZLS"
    if command -v zls >/dev/null 2>&1; then
      ok "using system zls: $(command -v zls) ($(zls --version 2>&1 | head -1))"
    else
      warn "zls not found on PATH and no parent ZLS checkout. Install ZLS (https://github.com/zigtools/zls) or set ZLS_PATH before using the server."
    fi
  fi
fi

# 3. MCP server
step "Installing MCP server deps"
( cd "$SCRIPT_DIR" && npm install --no-audit --no-fund --silent )
ok "npm install complete"

step "Building MCP server"
( cd "$SCRIPT_DIR" && npm run build --silent )
ok "built dist/index.js"

# 4. Verify
step "Verifying setup"
cd "$SCRIPT_DIR"
if ! node dist/index.js --check; then
  warn "--check failed — see output above. Continuing to print config anyway."
fi

step "Claude Code registration command"
CMD=$(node dist/index.js --print-claude-add)
printf "    %s\n" "$CMD"

step "Claude Desktop config snippet"
printf "    Add this to ~/Library/Application Support/Claude/claude_desktop_config.json (macOS):\n\n"
node dist/index.js --print-config | sed 's/^/    /'

if [[ $REGISTER -eq 1 ]]; then
  step "Registering with Claude Code"
  if ! command -v claude >/dev/null 2>&1; then
    die "claude CLI not found. Install Claude Code (https://docs.anthropic.com/claude-code) or omit --register."
  fi
  eval "$CMD"
  ok "registered with Claude Code"
fi

printf "\n\033[1;32mSetup complete.\033[0m\n"
