import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";

type JsonRpcId = number | string;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

export interface LspClientOptions {
  zlsPath?: string;
  rootUri?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
}

export class LspClient extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<JsonRpcId, Pending>();
  private buffer = Buffer.alloc(0);
  private opened = new Set<string>();
  private initialized = false;
  private diagnostics = new Map<string, unknown[]>();

  constructor(private opts: LspClientOptions = {}) {
    super();
  }

  async start(): Promise<void> {
    if (this.proc) return;
    const bin = this.opts.zlsPath ?? process.env.ZLS_PATH ?? "zls";
    const args = this.opts.args ?? [];
    this.proc = spawn(bin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...(this.opts.env ?? {}) },
    });
    this.proc.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
    this.proc.stderr.on("data", (chunk: Buffer) =>
      this.emit("stderr", chunk.toString("utf8")),
    );
    this.proc.on("exit", (code, signal) => {
      this.emit("exit", { code, signal });
      this.proc = null;
      for (const [, p] of this.pending)
        p.reject(new Error(`zls exited (code=${code}, signal=${signal})`));
      this.pending.clear();
    });

    const rootUri =
      this.opts.rootUri ?? pathToFileURL(process.cwd()).toString();
    const initResult = await this.request("initialize", {
      processId: process.pid,
      clientInfo: { name: "zls-mcp-server", version: "0.1.0" },
      rootUri,
      capabilities: {
        textDocument: {
          synchronization: { didSave: true, willSave: false },
          hover: { contentFormat: ["markdown", "plaintext"] },
          completion: {
            completionItem: { snippetSupport: false, documentationFormat: ["markdown", "plaintext"] },
          },
          definition: { linkSupport: false },
          declaration: { linkSupport: false },
          typeDefinition: { linkSupport: false },
          implementation: { linkSupport: false },
          references: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          formatting: {},
          publishDiagnostics: {},
          rename: { prepareSupport: true },
          signatureHelp: { signatureInformation: { documentationFormat: ["markdown", "plaintext"] } },
          codeAction: { dynamicRegistration: false },
          semanticTokens: {
            dynamicRegistration: false,
            requests: { range: false, full: true },
            tokenTypes: [
              "namespace", "type", "class", "enum", "interface", "struct",
              "typeParameter", "parameter", "variable", "property", "enumMember",
              "event", "function", "method", "macro", "keyword", "modifier",
              "comment", "string", "number", "regexp", "operator",
            ],
            tokenModifiers: [
              "declaration", "definition", "readonly", "static", "deprecated",
              "abstract", "async", "modification", "documentation", "defaultLibrary",
            ],
            formats: ["relative"],
          },
          inlayHint: { dynamicRegistration: false },
          foldingRange: { dynamicRegistration: false, lineFoldingOnly: false },
          selectionRange: { dynamicRegistration: false },
        },
        workspace: {
          configuration: false,
          workspaceFolders: true,
          symbol: { dynamicRegistration: false },
        },
      },
      workspaceFolders: [{ uri: rootUri, name: "root" }],
    });
    this.emit("initialize", initResult);
    this.notify("initialized", {});
    this.initialized = true;
  }

  async stop(): Promise<void> {
    if (!this.proc) return;
    try {
      await this.request("shutdown", null).catch(() => {});
      this.notify("exit", null);
    } finally {
      this.proc?.kill();
      this.proc = null;
    }
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    const msg: JsonRpcRequest = { jsonrpc: "2.0", id, method, params };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
      });
      this.write(msg);
    });
  }

  notify(method: string, params: unknown): void {
    const msg: JsonRpcNotification = { jsonrpc: "2.0", method, params };
    this.write(msg);
  }

  async ensureOpen(uri: string, languageId = "zig"): Promise<void> {
    if (this.opened.has(uri)) return;
    const path = decodeURIComponent(new URL(uri).pathname);
    const text = await readFile(path, "utf8");
    this.notify("textDocument/didOpen", {
      textDocument: { uri, languageId, version: 1, text },
    });
    this.opened.add(uri);
  }

  getDiagnostics(uri: string): unknown[] {
    return this.diagnostics.get(uri) ?? [];
  }

  private write(msg: object): void {
    if (!this.proc) throw new Error("zls not started");
    const body = Buffer.from(JSON.stringify(msg), "utf8");
    const header = Buffer.from(
      `Content-Length: ${body.length}\r\n\r\n`,
      "ascii",
    );
    this.proc.stdin.write(Buffer.concat([header, body]));
  }

  private onStdout(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = this.buffer.slice(0, headerEnd).toString("ascii");
      const match = header.match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }
      const len = parseInt(match[1], 10);
      const start = headerEnd + 4;
      if (this.buffer.length < start + len) return;
      const body = this.buffer.slice(start, start + len).toString("utf8");
      this.buffer = this.buffer.slice(start + len);
      try {
        const msg = JSON.parse(body) as
          | JsonRpcResponse
          | JsonRpcNotification
          | JsonRpcRequest;
        this.dispatch(msg);
      } catch (err) {
        this.emit("error", err);
      }
    }
  }

  private dispatch(
    msg: JsonRpcResponse | JsonRpcNotification | JsonRpcRequest,
  ): void {
    const hasId = "id" in msg && (msg as { id?: JsonRpcId }).id !== undefined;
    const hasMethod = "method" in msg;
    if (hasId && !hasMethod) {
      const r = msg as JsonRpcResponse;
      const p = this.pending.get(r.id);
      if (!p) return;
      this.pending.delete(r.id);
      if (r.error) p.reject(new Error(`${r.error.code}: ${r.error.message}`));
      else p.resolve(r.result);
      return;
    }
    if (hasMethod) {
      const m = msg as JsonRpcNotification | JsonRpcRequest;
      if (m.method === "textDocument/publishDiagnostics") {
        const params = m.params as {
          uri: string;
          diagnostics: unknown[];
        };
        this.diagnostics.set(params.uri, params.diagnostics);
      }
      this.emit("notification", m);
      if (hasId) {
        this.write({
          jsonrpc: "2.0",
          id: (m as JsonRpcRequest).id,
          error: { code: -32601, message: `method not handled: ${m.method}` },
        });
      }
    }
  }
}

export function pathToUri(path: string): string {
  return pathToFileURL(path).toString();
}
