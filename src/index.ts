#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { resolve } from "node:path";
import { LspClient, pathToUri } from "./lsp-client.js";
import { AiHelper, aiEnabled, readFileSlice } from "./ai.js";
import { findZls } from "./find-zls.js";

function resolveZls(): { path: string | undefined; source: string } {
  if (process.env.ZLS_PATH) return { path: process.env.ZLS_PATH, source: "ZLS_PATH env" };
  const found = findZls();
  if (found) return { path: found.path, source: found.source };
  return { path: undefined, source: "not found" };
}

const resolved = resolveZls();
const lsp = new LspClient({ zlsPath: resolved.path, rootUri: process.env.ZLS_ROOT_URI });
const ai: AiHelper | null = aiEnabled()
  ? new AiHelper(lsp, { apiKey: process.env.ANTHROPIC_API_KEY! })
  : null;

lsp.on("stderr", (s: string) => process.stderr.write(`[zls] ${s}`));
lsp.on("exit", ({ code, signal }) =>
  process.stderr.write(`[zls] exited code=${code} signal=${signal}\n`),
);

async function ensureStarted(): Promise<void> {
  if (!lsp.isInitialized()) {
    if (!resolved.path) {
      throw new Error(
        "ZLS binary not found. Set ZLS_PATH, install zls onto PATH, " +
          "or build ZLS (zig build -Doptimize=ReleaseSafe) in the parent repo.",
      );
    }
    await lsp.start();
  }
}

function uriOf(file: string): string {
  return pathToUri(resolve(file));
}

const tools: Tool[] = [
  {
    name: "zig_hover",
    description:
      "Hover info (type, doc) for a symbol at file:line:character. Position is 0-indexed line/character.",
    inputSchema: {
      type: "object",
      required: ["file", "line", "character"],
      properties: {
        file: { type: "string", description: "Absolute or relative path to .zig file" },
        line: { type: "number", description: "0-indexed line" },
        character: { type: "number", description: "0-indexed UTF-16 character offset" },
      },
    },
  },
  {
    name: "zig_definition",
    description: "Goto definition for symbol at file:line:character.",
    inputSchema: {
      type: "object",
      required: ["file", "line", "character"],
      properties: {
        file: { type: "string" },
        line: { type: "number" },
        character: { type: "number" },
      },
    },
  },
  {
    name: "zig_references",
    description: "Find references to symbol at file:line:character.",
    inputSchema: {
      type: "object",
      required: ["file", "line", "character"],
      properties: {
        file: { type: "string" },
        line: { type: "number" },
        character: { type: "number" },
        includeDeclaration: { type: "boolean", default: true },
      },
    },
  },
  {
    name: "zig_completion",
    description: "Code completion candidates at file:line:character.",
    inputSchema: {
      type: "object",
      required: ["file", "line", "character"],
      properties: {
        file: { type: "string" },
        line: { type: "number" },
        character: { type: "number" },
        limit: { type: "number", default: 50 },
      },
    },
  },
  {
    name: "zig_document_symbols",
    description: "Outline of declarations in a Zig file.",
    inputSchema: {
      type: "object",
      required: ["file"],
      properties: { file: { type: "string" } },
    },
  },
  {
    name: "zig_diagnostics",
    description:
      "Diagnostics ZLS published for a Zig file. Opens the file if not already open.",
    inputSchema: {
      type: "object",
      required: ["file"],
      properties: {
        file: { type: "string" },
        waitMs: {
          type: "number",
          description: "Milliseconds to wait for diagnostics after open",
          default: 500,
        },
      },
    },
  },
  {
    name: "zig_format",
    description: "Format a Zig file via ZLS (uses zig fmt).",
    inputSchema: {
      type: "object",
      required: ["file"],
      properties: { file: { type: "string" } },
    },
  },
  {
    name: "zig_signature_help",
    description: "Signature help (parameter info) at file:line:character.",
    inputSchema: {
      type: "object",
      required: ["file", "line", "character"],
      properties: {
        file: { type: "string" },
        line: { type: "number" },
        character: { type: "number" },
      },
    },
  },
  {
    name: "zig_declaration",
    description: "Goto declaration for symbol at file:line:character.",
    inputSchema: {
      type: "object",
      required: ["file", "line", "character"],
      properties: {
        file: { type: "string" },
        line: { type: "number" },
        character: { type: "number" },
      },
    },
  },
  {
    name: "zig_type_definition",
    description: "Goto type definition for symbol at file:line:character.",
    inputSchema: {
      type: "object",
      required: ["file", "line", "character"],
      properties: {
        file: { type: "string" },
        line: { type: "number" },
        character: { type: "number" },
      },
    },
  },
  {
    name: "zig_implementation",
    description: "Goto implementation for symbol at file:line:character.",
    inputSchema: {
      type: "object",
      required: ["file", "line", "character"],
      properties: {
        file: { type: "string" },
        line: { type: "number" },
        character: { type: "number" },
      },
    },
  },
  {
    name: "zig_rename",
    description: "Rename symbol at file:line:character to newName. Returns WorkspaceEdit.",
    inputSchema: {
      type: "object",
      required: ["file", "line", "character", "newName"],
      properties: {
        file: { type: "string" },
        line: { type: "number" },
        character: { type: "number" },
        newName: { type: "string" },
      },
    },
  },
  {
    name: "zig_code_actions",
    description: "Code actions available for a range. Pass startLine/startChar/endLine/endChar (0-indexed).",
    inputSchema: {
      type: "object",
      required: ["file", "startLine", "startChar", "endLine", "endChar"],
      properties: {
        file: { type: "string" },
        startLine: { type: "number" },
        startChar: { type: "number" },
        endLine: { type: "number" },
        endChar: { type: "number" },
      },
    },
  },
  {
    name: "zig_semantic_tokens",
    description: "Whole-document semantic tokens (LSP encoded form).",
    inputSchema: {
      type: "object",
      required: ["file"],
      properties: { file: { type: "string" } },
    },
  },
  {
    name: "zig_inlay_hints",
    description: "Inlay hints for a range (parameter names, types).",
    inputSchema: {
      type: "object",
      required: ["file", "startLine", "startChar", "endLine", "endChar"],
      properties: {
        file: { type: "string" },
        startLine: { type: "number" },
        startChar: { type: "number" },
        endLine: { type: "number" },
        endChar: { type: "number" },
      },
    },
  },
  {
    name: "zig_folding_ranges",
    description: "Folding regions for a Zig file.",
    inputSchema: {
      type: "object",
      required: ["file"],
      properties: { file: { type: "string" } },
    },
  },
  {
    name: "zig_selection_ranges",
    description: "Selection ranges for one or more positions.",
    inputSchema: {
      type: "object",
      required: ["file", "positions"],
      properties: {
        file: { type: "string" },
        positions: {
          type: "array",
          items: {
            type: "object",
            required: ["line", "character"],
            properties: {
              line: { type: "number" },
              character: { type: "number" },
            },
          },
        },
      },
    },
  },
  {
    name: "zig_workspace_symbols",
    description: "Search workspace symbols by query string.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: { query: { type: "string" } },
    },
  },
];

const aiTools: Tool[] = [
  {
    name: "zig_ai_explain",
    description:
      "AI: explain a range of Zig code. Combines ZLS hover context with Claude. Requires ANTHROPIC_API_KEY.",
    inputSchema: {
      type: "object",
      required: ["file", "startLine", "endLine"],
      properties: {
        file: { type: "string" },
        startLine: { type: "number" },
        endLine: { type: "number" },
      },
    },
  },
  {
    name: "zig_ai_suggest_refactor",
    description:
      "AI: propose a refactor for a range of Zig code given a goal (e.g. 'extract helper', 'reduce allocations'). Requires ANTHROPIC_API_KEY.",
    inputSchema: {
      type: "object",
      required: ["file", "startLine", "endLine", "goal"],
      properties: {
        file: { type: "string" },
        startLine: { type: "number" },
        endLine: { type: "number" },
        goal: { type: "string" },
      },
    },
  },
  {
    name: "zig_ai_generate_docstring",
    description:
      "AI: generate a Zig doc comment (`///` lines) for a declaration range. Requires ANTHROPIC_API_KEY.",
    inputSchema: {
      type: "object",
      required: ["file", "startLine", "endLine"],
      properties: {
        file: { type: "string" },
        startLine: { type: "number" },
        endLine: { type: "number" },
      },
    },
  },
  {
    name: "zig_ai_review",
    description:
      "AI: review a range of Zig code for bugs, idiom violations, unsafe patterns. Requires ANTHROPIC_API_KEY.",
    inputSchema: {
      type: "object",
      required: ["file", "startLine", "endLine"],
      properties: {
        file: { type: "string" },
        startLine: { type: "number" },
        endLine: { type: "number" },
      },
    },
  },
];

if (ai) tools.push(...aiTools);

const server = new Server(
  { name: "zls-mcp-server", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  await ensureStarted();
  const args = (req.params.arguments ?? {}) as Record<string, any>;
  try {
    const result = await dispatch(req.params.name, args);
    return {
      content: [
        { type: "text", text: JSON.stringify(result, null, 2) },
      ],
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      isError: true,
      content: [{ type: "text", text: `error: ${message}` }],
    };
  }
});

async function dispatch(name: string, args: Record<string, any>): Promise<unknown> {
  switch (name) {
    case "zig_hover": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/hover", {
        textDocument: { uri },
        position: { line: args.line, character: args.character },
      });
    }
    case "zig_definition": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/definition", {
        textDocument: { uri },
        position: { line: args.line, character: args.character },
      });
    }
    case "zig_references": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/references", {
        textDocument: { uri },
        position: { line: args.line, character: args.character },
        context: { includeDeclaration: args.includeDeclaration ?? true },
      });
    }
    case "zig_completion": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      const res = (await lsp.request("textDocument/completion", {
        textDocument: { uri },
        position: { line: args.line, character: args.character },
      })) as { items?: unknown[] } | unknown[] | null;
      const items = Array.isArray(res) ? res : (res?.items ?? []);
      const limit = typeof args.limit === "number" ? args.limit : 50;
      return items.slice(0, limit);
    }
    case "zig_document_symbols": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/documentSymbol", {
        textDocument: { uri },
      });
    }
    case "zig_diagnostics": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      const wait = typeof args.waitMs === "number" ? args.waitMs : 500;
      await new Promise((r) => setTimeout(r, wait));
      return lsp.getDiagnostics(uri);
    }
    case "zig_format": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/formatting", {
        textDocument: { uri },
        options: { tabSize: 4, insertSpaces: true },
      });
    }
    case "zig_signature_help": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/signatureHelp", {
        textDocument: { uri },
        position: { line: args.line, character: args.character },
      });
    }
    case "zig_declaration": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/declaration", {
        textDocument: { uri },
        position: { line: args.line, character: args.character },
      });
    }
    case "zig_type_definition": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/typeDefinition", {
        textDocument: { uri },
        position: { line: args.line, character: args.character },
      });
    }
    case "zig_implementation": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/implementation", {
        textDocument: { uri },
        position: { line: args.line, character: args.character },
      });
    }
    case "zig_rename": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/rename", {
        textDocument: { uri },
        position: { line: args.line, character: args.character },
        newName: args.newName,
      });
    }
    case "zig_code_actions": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/codeAction", {
        textDocument: { uri },
        range: {
          start: { line: args.startLine, character: args.startChar },
          end: { line: args.endLine, character: args.endChar },
        },
        context: { diagnostics: lsp.getDiagnostics(uri) ?? [] },
      });
    }
    case "zig_semantic_tokens": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/semanticTokens/full", {
        textDocument: { uri },
      });
    }
    case "zig_inlay_hints": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/inlayHint", {
        textDocument: { uri },
        range: {
          start: { line: args.startLine, character: args.startChar },
          end: { line: args.endLine, character: args.endChar },
        },
      });
    }
    case "zig_folding_ranges": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/foldingRange", {
        textDocument: { uri },
      });
    }
    case "zig_selection_ranges": {
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      return lsp.request("textDocument/selectionRange", {
        textDocument: { uri },
        positions: args.positions,
      });
    }
    case "zig_workspace_symbols": {
      return lsp.request("workspace/symbol", { query: args.query });
    }
    case "zig_ai_explain": {
      if (!ai) throw new Error("AI tools disabled: ANTHROPIC_API_KEY not set");
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      const slice = await readFileSlice(resolve(args.file), args.startLine, args.endLine);
      const hover = await lsp
        .request("textDocument/hover", {
          textDocument: { uri },
          position: { line: args.startLine, character: 0 },
        })
        .catch(() => null);
      return { text: await ai.explain(uri, slice, hover) };
    }
    case "zig_ai_suggest_refactor": {
      if (!ai) throw new Error("AI tools disabled: ANTHROPIC_API_KEY not set");
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      const slice = await readFileSlice(resolve(args.file), args.startLine, args.endLine);
      return { text: await ai.suggestRefactor(uri, slice, args.goal) };
    }
    case "zig_ai_generate_docstring": {
      if (!ai) throw new Error("AI tools disabled: ANTHROPIC_API_KEY not set");
      const slice = await readFileSlice(resolve(args.file), args.startLine, args.endLine);
      return { text: await ai.generateDocstring(slice) };
    }
    case "zig_ai_review": {
      if (!ai) throw new Error("AI tools disabled: ANTHROPIC_API_KEY not set");
      const uri = uriOf(args.file);
      await lsp.ensureOpen(uri);
      const slice = await readFileSlice(resolve(args.file), args.startLine, args.endLine);
      // Nudge ZLS to publish diagnostics first
      await new Promise((r) => setTimeout(r, 500));
      const diags = lsp.getDiagnostics(uri);
      return { text: await ai.review(uri, slice, diags) };
    }
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(
    `zls-mcp-server ready (stdio) — ZLS: ${resolved.path ?? "unresolved"} (${resolved.source}) — ${tools.length} tools (AI ${ai ? "on" : "off"})\n`,
  );
}

const shutdown = async () => {
  try {
    await lsp.stop();
  } finally {
    process.exit(0);
  }
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function printHelp(): void {
  process.stdout.write(
    `zls-mcp-server — MCP bridge to ZLS

Usage:
  zls-mcp-server                 Run the MCP server over stdio (default).
  zls-mcp-server --check         Probe for ZLS, verify it launches, print status, exit.
  zls-mcp-server --print-config  Print a Claude Desktop mcpServers JSON snippet to stdout.
  zls-mcp-server --print-claude-add
                                 Print the 'claude mcp add' command to register this server.
  zls-mcp-server --help          Show this message.
  zls-mcp-server --version       Show version.

Environment:
  ZLS_PATH            Path to the zls binary (auto-detected if unset).
  ZLS_ROOT_URI        Workspace root URI (defaults to cwd as file://).
  ANTHROPIC_API_KEY   Enable AI tools (zig_ai_*).
  ANTHROPIC_MODEL     Claude model for AI tools (default: claude-sonnet-4-6).
`,
  );
}

async function runCheck(): Promise<number> {
  process.stdout.write(`ZLS path : ${resolved.path ?? "(not found)"}\n`);
  process.stdout.write(`source   : ${resolved.source}\n`);
  process.stdout.write(`AI tools : ${ai ? "enabled" : "disabled (no ANTHROPIC_API_KEY)"}\n`);
  if (!resolved.path) return 1;
  try {
    await lsp.start();
    process.stdout.write(`init OK  : ZLS initialized successfully\n`);
    await lsp.stop();
    return 0;
  } catch (err) {
    process.stdout.write(`init FAIL: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

function printClaudeDesktopConfig(): void {
  const entry = process.argv[1] || "zls-mcp-server";
  const env: Record<string, string> = {};
  if (resolved.path) env.ZLS_PATH = resolved.path;
  if (process.env.ANTHROPIC_API_KEY) env.ANTHROPIC_API_KEY = "<your-key>";
  const snippet = {
    mcpServers: {
      zig: {
        command: entry.endsWith(".js") ? "node" : entry,
        args: entry.endsWith(".js") ? [entry] : [],
        env,
      },
    },
  };
  process.stdout.write(JSON.stringify(snippet, null, 2) + "\n");
}

function printClaudeAdd(): void {
  const entry = process.argv[1] || "zls-mcp-server";
  const envArgs: string[] = [];
  if (resolved.path) envArgs.push(`--env ZLS_PATH=${resolved.path}`);
  if (process.env.ANTHROPIC_API_KEY) envArgs.push(`--env ANTHROPIC_API_KEY=<your-key>`);
  const cmd = entry.endsWith(".js")
    ? `node ${entry}`
    : entry;
  process.stdout.write(`claude mcp add zig ${envArgs.join(" ")} -- ${cmd}\n`);
}

function version(): string {
  return "0.1.0";
}

(async () => {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    printHelp();
    process.exit(0);
  }
  if (argv.includes("--version") || argv.includes("-V")) {
    process.stdout.write(version() + "\n");
    process.exit(0);
  }
  if (argv.includes("--check")) {
    const code = await runCheck();
    process.exit(code);
  }
  if (argv.includes("--print-config")) {
    printClaudeDesktopConfig();
    process.exit(0);
  }
  if (argv.includes("--print-claude-add")) {
    printClaudeAdd();
    process.exit(0);
  }
  try {
    await main();
  } catch (err) {
    process.stderr.write(`fatal: ${err}\n`);
    process.exit(1);
  }
})();
