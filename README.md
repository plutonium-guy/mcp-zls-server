# mcp-zls-server

> An MCP bridge from the [Model Context Protocol](https://modelcontextprotocol.io) ecosystem — Claude Code, Claude Desktop, Cursor, Continue, Zed, etc. — to [**ZLS**](https://github.com/zigtools/zls), the Zig Language Server.
>
> With this server wired up, Claude can read, navigate, analyze, and refactor Zig codebases using the same semantic information a modern IDE uses: hover types, goto definition, references, completions, diagnostics, rename, code actions, semantic tokens, and more — plus optional AI-augmented tools powered by the Claude API.

---

## Table of contents

- [Overview](#overview)
- [Quick start](#quick-start)
- [Tool reference](#tool-reference)
  - [Core LSP-backed tools (18)](#core-lsp-backed-tools-18)
  - [AI-augmented tools (4, opt-in)](#ai-augmented-tools-4-opt-in)
- [Configuration](#configuration)
  - [Environment variables](#environment-variables)
  - [Binaries](#binaries)
- [Client integration](#client-integration)
  - [Claude Code](#claude-code)
  - [Claude Desktop](#claude-desktop)
  - [Cursor / Continue / Zed](#cursor--continue--zed)
  - [Direct stdio](#direct-stdio)
- [Architecture](#architecture)
- [Development](#development)
- [Integration testing](#integration-testing)
- [Publishing](#publishing)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [License](#license)

---

## Overview

`zls-mcp-server` is a thin, high-fidelity MCP server that spawns ZLS as a subprocess and translates MCP tool calls into LSP JSON-RPC requests (and vice versa for server-pushed events like diagnostics). Every tool name is prefixed with `zig_` so it is easy to identify in multi-server MCP sessions.

The goal is **parity with ZLS's IDE feature set**, exposed in a way that is friendly to an AI assistant: predictable argument names, 0-indexed UTF-16 positions as specified by LSP, and JSON-encoded responses.

### What this is

- A subprocess bridge: **MCP → LSP → ZLS**.
- Written in TypeScript, runs on Node.js ≥ 20.
- Fully end-to-end tested against a real ZLS binary (20/20 checks pass).
- Publish-ready as `mcp-zls-server`.

### What this is not

- Not a reimplementation of ZLS. All language logic is delegated to ZLS.
- Not a general-purpose LSP↔MCP bridge. It is Zig-specific in tool naming, but the translation layer could be generalized.
- Not a replacement for an editor LSP integration. If you want Zig IDE features inside your editor, use ZLS directly. This server is for AI clients.

---

## Quick start

### One-shot setup (recommended)

```bash
cd mcp-server
bash setup.sh            # or: npm run setup
```

`setup.sh` checks Node ≥ 20, builds ZLS if needed (requires Zig ≥ 0.16.0), installs and builds the MCP server, runs `--check` to verify ZLS launches, then prints both a `claude mcp add` command and a Claude Desktop config snippet you can paste.

To also register with Claude Code automatically:

```bash
bash setup.sh --register
```

If you already have `zls` on `PATH` and want to skip the ZLS build:

```bash
bash setup.sh --skip-zls
```

### Manual steps

```bash
# 1. Build ZLS (requires Zig ≥ 0.16.0)
cd /path/to/zls
zig build -Doptimize=ReleaseSafe          # produces zig-out/bin/zls

# 2. Build the MCP server
cd mcp-server && npm install && npm run build

# 3. Verify + print registration command
node dist/index.js --check
node dist/index.js --print-claude-add     # prints `claude mcp add ...`
```

Inside a Claude Code session, use `/mcp` to see the server and its tools. Claude can now call `mcp__zig__zig_hover`, `mcp__zig__zig_definition`, etc.

### CLI flags

The entry point also works as a one-shot CLI:

| Flag | Effect |
| --- | --- |
| `--check` | Probe for ZLS, verify it launches, print status, exit. |
| `--print-config` | Emit a ready-to-paste Claude Desktop `mcpServers` JSON snippet. |
| `--print-claude-add` | Emit the exact `claude mcp add ...` command. |
| `--help` | Full usage. |
| `--version` | Print version. |

### Auto-discovery of ZLS

If `ZLS_PATH` is not set, the server searches in order:

1. `$PATH` — `which zls`
2. Repo-relative — `../zig-out/bin/zls`, `../../zig-out/bin/zls`
3. User installs — `~/.local/share/zls`, `~/.local/bin`, `~/bin`, `~/.cargo/bin`, `~/.cache/zigtools/zls`
4. System paths — `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`

The first match that passes `zls --version` wins. The chosen path and its discovery source are logged to stderr on startup.

---

## Tool reference

All position-based tools use **0-indexed** `line` and `character` values, where `character` is a UTF-16 code-unit offset, matching the LSP specification.

`file` arguments may be absolute or relative to the server's working directory. On first reference, the file is auto-opened via `textDocument/didOpen`, so there is no need to open files manually.

### Core LSP-backed tools (18)

| Tool | Inputs | Returns | Description |
| --- | --- | --- | --- |
| `zig_hover` | `file`, `line`, `character` | `Hover` | Type signature + doc comment at a position. |
| `zig_definition` | `file`, `line`, `character` | `Location[]` | Jump to the definition of the symbol at a position. |
| `zig_declaration` | `file`, `line`, `character` | `Location[]` | Jump to the declaration. |
| `zig_type_definition` | `file`, `line`, `character` | `Location[]` | Jump to the *type* of the symbol. |
| `zig_implementation` | `file`, `line`, `character` | `Location[]` | Jump to the implementation (useful for vtable-style dispatch). |
| `zig_references` | `file`, `line`, `character`, `includeDeclaration?` | `Location[]` | All references to a symbol. |
| `zig_completion` | `file`, `line`, `character`, `limit?` | `CompletionItem[]` | Completion candidates at a position, capped (default 50). |
| `zig_document_symbols` | `file` | `DocumentSymbol[]` | Outline of declarations in a file (hierarchical). |
| `zig_workspace_symbols` | `query` | `SymbolInformation[]` | Fuzzy symbol search across the workspace. |
| `zig_diagnostics` | `file`, `waitMs?` | `Diagnostic[]` | Diagnostics for a file. Waits briefly (default 500 ms) for ZLS to publish before returning. |
| `zig_format` | `file` | `TextEdit[]` or `null` | Formatting edits (via `zig fmt`). `null` means already formatted. |
| `zig_signature_help` | `file`, `line`, `character` | `SignatureHelp` | Parameter info inside a call expression. |
| `zig_rename` | `file`, `line`, `character`, `newName` | `WorkspaceEdit` | Rename a symbol across the workspace. |
| `zig_code_actions` | `file`, `startLine`, `startChar`, `endLine`, `endChar` | `CodeAction[]` | Code actions available for a range (includes current diagnostics as context). |
| `zig_semantic_tokens` | `file` | `SemanticTokens` | Whole-document semantic tokens in LSP-encoded form. |
| `zig_inlay_hints` | `file`, `startLine`, `startChar`, `endLine`, `endChar` | `InlayHint[]` | Inlay hints (parameter names, inferred types) over a range. |
| `zig_folding_ranges` | `file` | `FoldingRange[]` | Folding regions for a file. |
| `zig_selection_ranges` | `file`, `positions[]` | `SelectionRange[]` | Selection ranges for one or more positions (useful for "expand selection"). |

All response shapes follow the [LSP specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/).

### AI-augmented tools (4, opt-in)

Registered only when `ANTHROPIC_API_KEY` is set in the server's environment. These tools combine LSP context (hover info, published diagnostics) with a Claude API call.

| Tool | Inputs | Returns | Description |
| --- | --- | --- | --- |
| `zig_ai_explain` | `file`, `startLine`, `endLine` | `{ text: string }` | Prose explanation of a range, augmented by ZLS hover context. |
| `zig_ai_suggest_refactor` | `file`, `startLine`, `endLine`, `goal` | `{ text: string }` | Propose a refactor for a range toward a stated goal (e.g. "extract helper", "reduce allocations"). |
| `zig_ai_generate_docstring` | `file`, `startLine`, `endLine` | `{ text: string }` | Generate `///` doc comment lines for a declaration. |
| `zig_ai_review` | `file`, `startLine`, `endLine` | `{ text: string }` | Review a range for bugs, idiom violations, unsafe patterns; includes current ZLS diagnostics in the prompt. |

Defaults: `ANTHROPIC_MODEL=claude-sonnet-4-6`, max tokens 2048. Override via env.

---

## Configuration

### Environment variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `ZLS_PATH` | no | `zls` on `PATH` | Absolute path to the ZLS binary. |
| `ZLS_ROOT_URI` | no | `file://<cwd>` | Workspace root URI sent to ZLS during LSP initialization. Set this to your project root for multi-file analysis. |
| `ANTHROPIC_API_KEY` | no | unset | Enables the four `zig_ai_*` tools. |
| `ANTHROPIC_MODEL` | no | `claude-sonnet-4-6` | Claude model for AI tools. |

### Binaries

The npm package exposes two bins, both pointing at the same entry point:

- `zls-mcp-server` — conventional name, matches the package name.
- `claude-lsp-zig` — Claude-branded alias, useful in MCP client configs that prefer the product-focused name.

After `npm install -g mcp-zls-server`, either name works.

---

## Client integration

### Claude Code

Register the server for the current project:

```bash
claude mcp add zig \
  --env ZLS_PATH=/absolute/path/to/zls/zig-out/bin/zls \
  --env ZLS_ROOT_URI=file:///absolute/path/to/your/zig/project \
  -- node /absolute/path/to/zls/mcp-server/dist/index.js
```

Scopes:

- `-s local` (default) — only the current project.
- `-s user` — all projects on this machine.
- `-s project` — committed to `.mcp.json` in the repo.

With AI tools:

```bash
claude mcp add zig \
  --env ZLS_PATH=/abs/path/zls \
  --env ANTHROPIC_API_KEY=sk-ant-... \
  -- node /abs/path/mcp-server/dist/index.js
```

Verify: `claude mcp list`, `claude mcp get zig`. In a session: `/mcp`.

### Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or the platform equivalent:

```json
{
  "mcpServers": {
    "zig": {
      "command": "node",
      "args": ["/absolute/path/to/zls/mcp-server/dist/index.js"],
      "env": {
        "ZLS_PATH": "/absolute/path/to/zls/zig-out/bin/zls",
        "ZLS_ROOT_URI": "file:///absolute/path/to/your/zig/project"
      }
    }
  }
}
```

Once published to npm, the shorter form:

```json
{
  "mcpServers": {
    "zig": {
      "command": "npx",
      "args": ["-y", "mcp-zls-server"],
      "env": { "ZLS_PATH": "/absolute/path/to/zls" }
    }
  }
}
```

Restart Claude Desktop after editing.

### Cursor / Continue / Zed

All three accept the same `command` / `args` / `env` shape via their respective MCP configs. See each client's MCP documentation for the exact file location. The `dist/index.js` entry point is the same.

### Direct stdio

For debugging or custom clients:

```bash
ZLS_PATH=/abs/path/to/zls node dist/index.js
```

The server speaks MCP over stdio (newline-delimited JSON-RPC 2.0). Send an `initialize` request, a `notifications/initialized` notification, then `tools/list` or `tools/call` requests.

---

## Architecture

```
┌────────────────────────┐
│ MCP client (Claude, …) │
└───────────┬────────────┘
            │  MCP over stdio
            │  (JSON-RPC 2.0, newline-delimited)
            ▼
┌────────────────────────┐
│     zls-mcp-server     │
│  ┌──────────────────┐  │
│  │ MCP Server       │  │  @modelcontextprotocol/sdk
│  ├──────────────────┤  │
│  │ Tool dispatch    │  │  src/index.ts
│  ├──────────────────┤  │
│  │ AI helper (opt)  │  │  src/ai.ts   ─► Anthropic API
│  ├──────────────────┤  │
│  │ LSP client       │  │  src/lsp-client.ts
│  └────────┬─────────┘  │
└───────────┼────────────┘
            │  LSP over stdio
            │  (Content-Length framed JSON-RPC 2.0)
            ▼
┌────────────────────────┐
│          ZLS           │
└────────────────────────┘
```

Source layout:

| File | Purpose |
| --- | --- |
| `src/index.ts` | MCP server, tool definitions, dispatch to LSP or AI. |
| `src/lsp-client.ts` | LSP JSON-RPC client: framed stdio, request/response correlation, `publishDiagnostics` capture, lazy `didOpen`. |
| `src/ai.ts` | Anthropic SDK wrapper with four prompts (explain, refactor, docstring, review). Gated on `ANTHROPIC_API_KEY`. |
| `test/integration.mjs` | End-to-end test: drives the server over stdio against a real ZLS, verifies every tool. |
| `test/fixtures/` | Sample `.zig` files used by the integration test. |

Design notes:

- **Lazy start**: ZLS is not spawned until the first tool call. `tools/list` works without ZLS, which keeps MCP client startup cheap.
- **Lazy open**: Files are opened on the first tool call that references them, using `textDocument/didOpen`. Subsequent calls reuse the open state.
- **Diagnostics**: LSP is a push-based protocol for diagnostics. The client caches the latest `publishDiagnostics` payload per URI; `zig_diagnostics` waits briefly for it to arrive after opening.
- **Completion capping**: `zig_completion` returns at most `limit` items (default 50) to keep MCP responses compact. ZLS may return hundreds for `std.`.
- **Server-to-client LSP requests**: Any unexpected LSP request from the server is rejected with method-not-found, keeping the bridge stateless.

---

## Development

```bash
npm install       # install deps and run initial tsc (prepare script)
npm run dev       # tsc --watch
npm run build     # tsc once
npm start         # node dist/index.js
```

TypeScript config targets ES2022 with ESM output. Strict mode is on.

### Adding a new tool

1. Add a `Tool` entry to the `tools` array in `src/index.ts`.
2. Add a `case "<name>":` branch in the `dispatch` function that issues the appropriate LSP request via `lsp.request(method, params)`.
3. If the operation reads a file, call `lsp.ensureOpen(uri)` first.
4. Add a test in `test/integration.mjs`.

If the new tool requires a capability ZLS gates on, declare it in the `capabilities` object passed to `initialize` in `src/lsp-client.ts`.

---

## Integration testing

The integration test suite spawns the MCP server, which in turn spawns a real ZLS, and drives every tool via stdio MCP.

```bash
# Build prerequisites
cd /path/to/zls && zig build -Doptimize=ReleaseSafe
cd mcp-server && npm install && npm run build

# Run
ZLS_PATH=/absolute/path/to/zls/zig-out/bin/zls npm run test:integration
```

Expected output:

```
[PASS] tools/list contains expected tools — 18 tools (AI off)
[PASS] zig_document_symbols returns add/main — 3 symbols
[PASS] zig_hover on add — …
…
20/20 passed
```

Exits non-zero on any failure. Add `ANTHROPIC_API_KEY` to also exercise the AI tools.

Fixtures:

- `test/fixtures/sample.zig` — a valid `add(a, b)` + `main()` program. Used for positive-path tool checks.
- `test/fixtures/broken.zig` — a file with a syntax error. Used to verify diagnostics propagation.

---

## Publishing

The package is configured for `npm publish` out of the box:

- `files[]` limits the tarball to `dist/`, `README.md`, `LICENSE` (13.9 kB total).
- `publishConfig.access=public` (harmless on unscoped packages, retained for future scope moves).
- `prepublishOnly` re-runs the TypeScript build.
- `bin` exposes both `zls-mcp-server` and `claude-lsp-zig` names.

```bash
npm run build
npm pack --dry-run   # sanity check
npm publish
```

---

## Troubleshooting

**"zls not started" or the server exits immediately.**
Check that `ZLS_PATH` points to an executable ZLS. Stderr from ZLS is forwarded to the server's stderr with a `[zls]` prefix.

**`zig_diagnostics` returns an empty list.**
ZLS publishes diagnostics asynchronously. Try increasing `waitMs` (e.g. `1500`). For files that require full Zig build-system analysis, ZLS may need a configured build runner — ensure `zig` is on `PATH`.

**`zig_completion` returns fewer items than expected.**
Responses are capped by `limit` (default 50). Pass a larger value if needed.

**Nothing happens in Claude Desktop after editing `claude_desktop_config.json`.**
Quit and relaunch Claude Desktop — it only reads the config on startup.

**I get `method not handled: <x>` errors in the server's stderr.**
ZLS is sending a server-to-client LSP request that the bridge does not implement. The bridge replies with method-not-found, which is safe but may produce noise. Open an issue with the method name if a feature depends on it.

**Permission denied running `dist/index.js` directly.**
The build output is invoked via `node dist/index.js`. The `bin` entries set the shebang so `npx mcp-zls-server` or the globally installed bin names work too.

---

## FAQ

**Why not just run ZLS directly as an MCP server?**
ZLS speaks LSP, not MCP. They are different protocols with different transport and semantics. This server is the translator.

**Does this replace ZLS in my editor?**
No. Keep using ZLS directly in your editor. This server is for AI clients that speak MCP.

**Why is every tool prefixed `zig_`?**
MCP tool names are flat across all connected servers. The prefix makes it trivial for an assistant to pick Zig-specific tooling over, say, a Python or TypeScript LSP bridge running alongside.

**Does it work with `zig` master / nightlies?**
It depends on whether ZLS supports the Zig version you use. Build ZLS against a matching Zig version. The bridge itself is Zig-version-agnostic.

**Can I run it without building ZLS from source?**
Yes — any ZLS binary works, including prebuilt releases. Just point `ZLS_PATH` at it.

**Why are the AI tools opt-in?**
To keep the default install free of API-key handling and outbound network requirements. The core bridge works entirely offline (except for whatever ZLS itself does).

**Does it support multi-root workspaces?**
Currently a single root URI is sent via `ZLS_ROOT_URI`. Multi-root could be added by extending the `initialize` call; contributions welcome.

**Will changes to files on disk be picked up?**
Yes, via `didOpen` on first touch. This server does not currently watch files for external changes mid-session; restart the MCP client (or the server) to reset the open-document state.

---

## License

MIT. See [LICENSE](./LICENSE).

Built as a companion to [ZLS](https://github.com/zigtools/zls). Bug reports and PRs welcome at [amiyamandal-dev/mcp-zls-server](https://github.com/amiyamandal-dev/mcp-zls-server/issues).
