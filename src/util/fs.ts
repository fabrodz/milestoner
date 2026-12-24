import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pause } from "./time.js";

const RENAME_RETRY_MS = 1_000;

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, "")) as T;
}

export function readJsonIfExists<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return readJson<T>(file);
  } catch {
    return null;
  }
}

export function readTextIfExists(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** Write via a sibling temp file + rename: a killed runner never leaves a half-written state.json. */
export function writeJsonAtomic(file: string, value: unknown, mode?: number): void {
  writeTextAtomic(file, JSON.stringify(value, null, 2) + "\n", mode);
}

export function writeTextAtomic(file: string, content: string, mode?: number): void {
  ensureDir(dirname(file));
  const tmp = join(dirname(file), `.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(tmp, content, { encoding: "utf8", mode });
  try {
    renameOver(tmp, file);
  } catch (err) {
    removeIfExists(tmp);
    throw err;
  }
}

/**
 * Windows refuses to replace a file another process has open, and the panel and `status` read these
 * files while the runner writes them. The refusal clears in milliseconds; a runner it killed would not.
 */
function renameOver(from: string, to: string): void {
  const deadline = Date.now() + RENAME_RETRY_MS;
  for (;;) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const refused = ["EPERM", "EACCES", "EBUSY"].includes((err as NodeJS.ErrnoException).code ?? "");
      if (process.platform !== "win32" || !refused || Date.now() > deadline) throw err;
    }
    pause(5);
  }
}

export function writeFileIfMissing(file: string, content: string): boolean {
  if (existsSync(file)) return false;
  ensureDir(dirname(file));
  writeFileSync(file, content, "utf8");
  return true;
}

export function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

export function mtime(path: string): Date | null {
  try {
    return statSync(path).mtime;
  } catch {
    return null;
  }
}

export function removeIfExists(file: string): void {
  rmSync(file, { force: true });
}
