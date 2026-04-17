#!/usr/bin/env node
// Integration test: drives mcp-server (which spawns real ZLS) end-to-end via stdio MCP.
// Usage: ZLS_PATH=/path/to/zls node test/integration.mjs
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { readFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const serverEntry = resolve(root, "dist/index.js");
const fixture = resolve(here, "fixtures/sample.zig");
const broken = resolve(here, "fixtures/broken.zig");

if (!process.env.ZLS_PATH) {
  console.error("ZLS_PATH not set");
  process.exit(2);
}

const proc = spawn("node", [serverEntry], {
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env },
});

let stderrBuf = "";
proc.stderr.on("data", (b) => {
  stderrBuf += b.toString("utf8");
});

let buf = Buffer.alloc(0);
const pending = new Map();

proc.stdout.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    // MCP stdio transport: newline-delimited JSON.
    const nl = buf.indexOf(0x0a);
    if (nl === -1) return;
    const line = buf.slice(0, nl).toString("utf8").trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id != null && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      p(msg);
    }
  }
});

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, (msg) => {
      if (msg.error) reject(new Error(`${method}: ${JSON.stringify(msg.error)}`));
      else resolve(msg.result);
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

function notify(method, params) {
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

async function call(name, args) {
  const r = await rpc("tools/call", { name, arguments: args });
  if (!r.content || !r.content[0]) throw new Error(`empty response for ${name}`);
  const text = r.content[0].text;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { isError: !!r.isError, result: parsed, raw: text };
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const tag = ok ? "PASS" : "FAIL";
  console.log(`[${tag}] ${name}${detail ? " — " + detail : ""}`);
}

async function main() {
  // 1. MCP handshake
  await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "integration-test", version: "0" },
  });
  notify("notifications/initialized");

  // 2. List tools
  const tools = await rpc("tools/list", {});
  const coreExpected = [
    "zig_hover",
    "zig_definition",
    "zig_references",
    "zig_completion",
    "zig_document_symbols",
    "zig_diagnostics",
    "zig_format",
    "zig_signature_help",
    "zig_declaration",
    "zig_type_definition",
    "zig_implementation",
    "zig_rename",
    "zig_code_actions",
    "zig_semantic_tokens",
    "zig_inlay_hints",
    "zig_folding_ranges",
    "zig_selection_ranges",
    "zig_workspace_symbols",
  ];
  const aiExpected = [
    "zig_ai_explain",
    "zig_ai_suggest_refactor",
    "zig_ai_generate_docstring",
    "zig_ai_review",
  ];
  const aiOn = !!process.env.ANTHROPIC_API_KEY;
  const expected = aiOn ? [...coreExpected, ...aiExpected] : coreExpected;
  const names = (tools.tools || []).map((t) => t.name).sort();
  const missing = expected.filter((e) => !names.includes(e));
  const unexpected = aiOn ? [] : aiExpected.filter((e) => names.includes(e));
  record(
    "tools/list contains expected tools",
    missing.length === 0 && unexpected.length === 0,
    missing.length ? `missing: ${missing.join(",")}` :
      unexpected.length ? `unexpected: ${unexpected.join(",")}` :
      `${names.length} tools (AI ${aiOn ? "on" : "off"})`,
  );

  // Compute a position: line 3 (0-indexed) of sample.zig
  // pub fn add(a: i32, b: i32) i32 {
  //         ^7  -> "add"
  const src = readFileSync(fixture, "utf8");
  const lines = src.split("\n");
  const addLineIdx = lines.findIndex((l) => l.includes("pub fn add"));
  const addCol = lines[addLineIdx].indexOf("add");
  const callLineIdx = lines.findIndex((l) => l.includes("add(2, 3)"));
  const callCol = lines[callLineIdx].indexOf("add(");

  // 3. document symbols
  {
    const r = await call("zig_document_symbols", { file: fixture });
    const ok = !r.isError && Array.isArray(r.result) && r.result.some((s) => s.name === "add" || s.name === "main");
    record("zig_document_symbols returns add/main", ok, ok ? `${r.result.length} symbols` : r.raw.slice(0, 200));
  }

  // 4. hover on add definition
  {
    const r = await call("zig_hover", { file: fixture, line: addLineIdx, character: addCol + 1 });
    const txt = JSON.stringify(r.result);
    const ok = !r.isError && txt.includes("add") || txt.includes("i32") || txt.includes("Adds");
    record("zig_hover on add", ok, txt.slice(0, 150));
  }

  // 5. definition from call site -> declaration
  {
    const r = await call("zig_definition", { file: fixture, line: callLineIdx, character: callCol + 1 });
    const arr = Array.isArray(r.result) ? r.result : (r.result ? [r.result] : []);
    const ok = !r.isError && arr.length > 0 && JSON.stringify(arr).includes(pathToFileURL(fixture).toString().split("/").pop());
    record("zig_definition jumps to add", ok, JSON.stringify(arr).slice(0, 200));
  }

  // 6. references
  {
    const r = await call("zig_references", { file: fixture, line: addLineIdx, character: addCol + 1 });
    const arr = Array.isArray(r.result) ? r.result : [];
    const ok = !r.isError && arr.length >= 1;
    record("zig_references for add returns >=1", ok, `${arr.length} refs`);
  }

  // 7. completion after `std.`
  {
    // build a temp position: insert nothing, just use existing `std.io.getStdOut()` — request completion at `.io`
    const ioLineIdx = lines.findIndex((l) => l.includes("std.io.getStdOut"));
    const ioCol = lines[ioLineIdx].indexOf("std.") + 4;
    const r = await call("zig_completion", { file: fixture, line: ioLineIdx, character: ioCol, limit: 100 });
    const arr = Array.isArray(r.result) ? r.result : [];
    const ok = !r.isError && arr.length > 0;
    record("zig_completion after std. returns items", ok, `${arr.length} candidates`);
  }

  // 8. signature help inside add( call
  {
    const r = await call("zig_signature_help", { file: fixture, line: callLineIdx, character: callCol + 4 });
    const ok = !r.isError && r.result && (r.result.signatures?.length ?? 0) >= 0;
    record("zig_signature_help inside add(", ok, JSON.stringify(r.result).slice(0, 150));
  }

  // 9. format
  {
    const r = await call("zig_format", { file: fixture });
    const ok = !r.isError && (Array.isArray(r.result) || r.result === null);
    record("zig_format returns edit list", ok, Array.isArray(r.result) ? `${r.result.length} edits` : String(r.result));
  }

  // 10. diagnostics on broken file (should produce >=1 diagnostic)
  {
    const r = await call("zig_diagnostics", { file: broken, waitMs: 2500 });
    const arr = Array.isArray(r.result) ? r.result : [];
    const ok = !r.isError && arr.length >= 1;
    record("zig_diagnostics on broken.zig >=1 diag", ok, `${arr.length} diagnostics${arr[0] ? ": " + JSON.stringify(arr[0]).slice(0, 150) : ""}`);
  }

  // 11. declaration
  {
    const r = await call("zig_declaration", { file: fixture, line: callLineIdx, character: callCol + 1 });
    const arr = Array.isArray(r.result) ? r.result : (r.result ? [r.result] : []);
    record("zig_declaration on add call", !r.isError && arr.length > 0, JSON.stringify(arr).slice(0, 150));
  }

  // 12. type_definition (on `result` const which is i32)
  {
    const resultLineIdx = lines.findIndex((l) => l.includes("const result = add"));
    const resultCol = lines[resultLineIdx].indexOf("result");
    const r = await call("zig_type_definition", { file: fixture, line: resultLineIdx, character: resultCol + 1 });
    record("zig_type_definition on result", !r.isError, JSON.stringify(r.result).slice(0, 150));
  }

  // 13. implementation
  {
    const r = await call("zig_implementation", { file: fixture, line: callLineIdx, character: callCol + 1 });
    record("zig_implementation on add call", !r.isError, JSON.stringify(r.result).slice(0, 150));
  }

  // 14. rename add → sum
  {
    const r = await call("zig_rename", { file: fixture, line: addLineIdx, character: addCol + 1, newName: "sum" });
    const changes = r.result?.changes || r.result?.documentChanges;
    record("zig_rename add → sum returns WorkspaceEdit", !r.isError && !!changes, JSON.stringify(changes).slice(0, 200));
  }

  // 15. code actions across whole file
  {
    const r = await call("zig_code_actions", {
      file: fixture, startLine: 0, startChar: 0, endLine: lines.length - 1, endChar: 0,
    });
    record("zig_code_actions returns array", !r.isError && Array.isArray(r.result), `${Array.isArray(r.result) ? r.result.length : "n/a"} actions`);
  }

  // 16. semantic tokens
  {
    const r = await call("zig_semantic_tokens", { file: fixture });
    const data = r.result?.data;
    record("zig_semantic_tokens returns data array", !r.isError && Array.isArray(data) && data.length > 0, `${data?.length ?? 0} ints`);
  }

  // 17. inlay hints over the add call line
  {
    const r = await call("zig_inlay_hints", {
      file: fixture, startLine: callLineIdx, startChar: 0, endLine: callLineIdx + 1, endChar: 0,
    });
    record("zig_inlay_hints returns array", !r.isError && Array.isArray(r.result), `${Array.isArray(r.result) ? r.result.length : "n/a"} hints`);
  }

  // 18. folding ranges
  {
    const r = await call("zig_folding_ranges", { file: fixture });
    record("zig_folding_ranges returns array", !r.isError && Array.isArray(r.result), `${Array.isArray(r.result) ? r.result.length : "n/a"} ranges`);
  }

  // 19. selection ranges
  {
    const r = await call("zig_selection_ranges", {
      file: fixture, positions: [{ line: addLineIdx, character: addCol + 1 }],
    });
    record("zig_selection_ranges returns array", !r.isError && Array.isArray(r.result) && r.result.length === 1, JSON.stringify(r.result).slice(0, 150));
  }

  // 20. workspace symbols
  {
    const r = await call("zig_workspace_symbols", { query: "add" });
    record("zig_workspace_symbols query=add", !r.isError && Array.isArray(r.result), `${Array.isArray(r.result) ? r.result.length : "n/a"} symbols`);
  }

  // 21. AI tool absent when no key
  if (!process.env.ANTHROPIC_API_KEY) {
    const hasAi = names.some((n) => n.startsWith("zig_ai_"));
    record("AI tools hidden when ANTHROPIC_API_KEY unset", !hasAi, hasAi ? "AI tools registered without key!" : "no zig_ai_* tools registered");
  } else {
    // With key, verify at least one AI tool works end-to-end
    const r = await call("zig_ai_generate_docstring", {
      file: fixture, startLine: addLineIdx, endLine: addLineIdx,
    });
    record("zig_ai_generate_docstring returns text", !r.isError && typeof r.result?.text === "string" && r.result.text.length > 0, (r.result?.text || "").slice(0, 120));
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (stderrBuf) console.log(`\n--- server stderr (last 1000 chars) ---\n${stderrBuf.slice(-1000)}`);
  proc.kill();
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("fatal:", err);
  console.error("stderr:", stderrBuf.slice(-2000));
  proc.kill();
  process.exit(1);
});
