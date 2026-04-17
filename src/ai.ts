import Anthropic from "@anthropic-ai/sdk";
import { readFile } from "node:fs/promises";
import type { LspClient } from "./lsp-client.js";

export interface AiConfig {
  apiKey: string;
  model?: string;
  maxTokens?: number;
}

export function aiEnabled(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

export class AiHelper {
  private client: Anthropic;
  private model: string;
  private maxTokens: number;

  constructor(private lsp: LspClient, cfg: AiConfig) {
    this.client = new Anthropic({ apiKey: cfg.apiKey });
    this.model = cfg.model ?? process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-6";
    this.maxTokens = cfg.maxTokens ?? 2048;
  }

  async explain(uri: string, sliceText: string, hover: unknown): Promise<string> {
    const prompt =
      `You are a Zig expert. Explain the following Zig code concisely. ` +
      `Cover: what it does, why (when intent is obvious from context), notable idioms or pitfalls. ` +
      `Do not restate trivial syntax.\n\n` +
      `File: ${uri}\n\n` +
      `Code:\n\`\`\`zig\n${sliceText}\n\`\`\`\n\n` +
      (hover ? `ZLS hover context:\n${JSON.stringify(hover, null, 2)}\n` : "");
    return this.complete(prompt);
  }

  async suggestRefactor(uri: string, sliceText: string, goal: string): Promise<string> {
    const prompt =
      `You are a Zig expert refactoring code. Goal: ${goal}\n\n` +
      `Return: (1) a unified diff-style before/after snippet, (2) one-paragraph rationale. ` +
      `Keep the public API unchanged unless the goal says otherwise. Preserve behavior.\n\n` +
      `File: ${uri}\n\n` +
      `Code:\n\`\`\`zig\n${sliceText}\n\`\`\``;
    return this.complete(prompt);
  }

  async generateDocstring(sliceText: string): Promise<string> {
    const prompt =
      `Generate a Zig doc comment (\`///\` lines) for the following declaration. ` +
      `Cover purpose, parameters, return value, errors if any. ` +
      `Do not include the declaration itself — return only the \`///\` lines, one per line.\n\n` +
      `Code:\n\`\`\`zig\n${sliceText}\n\`\`\``;
    return this.complete(prompt);
  }

  async review(uri: string, sliceText: string, diagnostics: unknown[]): Promise<string> {
    const prompt =
      `You are a senior Zig reviewer. Review the following code for: bugs, unsafe patterns, ` +
      `idiom violations, error-handling gaps, allocator correctness, memory safety. ` +
      `Output a concise bulleted list of findings with severity (info|warning|error).\n\n` +
      `File: ${uri}\n\n` +
      (diagnostics.length ? `Existing ZLS diagnostics:\n${JSON.stringify(diagnostics, null, 2)}\n\n` : "") +
      `Code:\n\`\`\`zig\n${sliceText}\n\`\`\``;
    return this.complete(prompt);
  }

  private async complete(prompt: string): Promise<string> {
    const res = await this.client.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      messages: [{ role: "user", content: prompt }],
    });
    const parts: string[] = [];
    for (const block of res.content) {
      if (block.type === "text") parts.push(block.text);
    }
    return parts.join("\n");
  }
}

export async function readFileSlice(
  path: string,
  startLine: number,
  endLine: number,
): Promise<string> {
  const text = await readFile(path, "utf8");
  const lines = text.split("\n");
  const lo = Math.max(0, startLine);
  const hi = Math.min(lines.length, endLine + 1);
  return lines.slice(lo, hi).join("\n");
}
