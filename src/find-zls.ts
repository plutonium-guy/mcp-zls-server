import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const IS_WIN = platform() === "win32";
const EXE = IS_WIN ? "zls.exe" : "zls";

function isExec(p: string): boolean {
  try {
    const s = statSync(p);
    return s.isFile();
  } catch {
    return false;
  }
}

function whichZls(): string | null {
  const paths = (process.env.PATH ?? "").split(delimiter);
  for (const dir of paths) {
    if (!dir) continue;
    const full = join(dir, EXE);
    if (isExec(full)) return full;
  }
  return null;
}

function probe(candidates: string[]): string | null {
  for (const c of candidates) {
    if (!c) continue;
    const abs = resolve(c);
    if (isExec(abs)) return abs;
  }
  return null;
}

function verify(bin: string): boolean {
  try {
    execFileSync(bin, ["--version"], { stdio: "ignore", timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export interface FindResult {
  path: string;
  source: string;
}

/**
 * Locate a usable ZLS binary. Order:
 *   1. ZLS_PATH env var
 *   2. $PATH lookup
 *   3. Repo-relative build output (../zig-out/bin/zls, ../../zig-out/bin/zls)
 *   4. Common user install locations
 */
export function findZls(extraHints: string[] = []): FindResult | null {
  const here = fileURLToPath(new URL(".", import.meta.url));

  if (process.env.ZLS_PATH) {
    const p = resolve(process.env.ZLS_PATH);
    if (isExec(p) && verify(p)) return { path: p, source: "ZLS_PATH env" };
  }

  const onPath = whichZls();
  if (onPath && verify(onPath)) return { path: onPath, source: "$PATH" };

  const home = homedir();
  const candidates = [
    ...extraHints,
    // Repo-relative: mcp-server/dist -> ../zig-out/bin/zls or ../../zig-out/bin/zls
    join(here, "..", "..", "zig-out", "bin", EXE),
    join(here, "..", "..", "..", "zig-out", "bin", EXE),
    join(here, "..", "zig-out", "bin", EXE),
    // User install locations
    join(home, ".local", "share", "zls", EXE),
    join(home, ".local", "bin", EXE),
    join(home, "bin", EXE),
    join(home, ".cargo", "bin", EXE),
    // zigtools-managed
    join(home, ".cache", "zigtools", "zls", EXE),
    join(home, "Library", "Application Support", "zls", EXE),
    // Common macOS locations
    "/opt/homebrew/bin/" + EXE,
    "/usr/local/bin/" + EXE,
    // Linux package paths
    "/usr/bin/" + EXE,
  ];

  const found = probe(candidates);
  if (found && verify(found)) return { path: found, source: "auto-detected" };
  return null;
}

export function findZlsOrThrow(): FindResult {
  const r = findZls();
  if (r) return r;
  throw new Error(
    "Could not locate a ZLS binary. Set ZLS_PATH=/abs/path/to/zls, " +
      "or install ZLS (https://github.com/zigtools/zls) onto PATH.",
  );
}
