import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { readJsonIfExists, removeIfExists, writeJsonAtomic } from "./util/fs.js";
import { resolveFrom } from "./paths.js";
import type { MilestonerConfig, Pulse } from "./types.js";

export interface LivenessSignal {
  path: string;
  mtime: Date;
}

const STALE_MS = 15 * 60 * 1000;
const HUNG_MS = 25 * 60 * 1000;

export type LivenessVerdict = "alive" | "slow" | "hung" | "unknown";

/** One set of thresholds for `status` and `runs` alike, so the two cannot disagree about a run. */
export function verdictFor(ageMs: number | null): LivenessVerdict {
  if (ageMs === null || !Number.isFinite(ageMs)) return "unknown";
  return ageMs < STALE_MS ? "alive" : ageMs < HUNG_MS ? "slow" : "hung";
}

function newestUnder(root: string, ignore: ReadonlySet<string>, depth: number): LivenessSignal | null {
  let best: LivenessSignal | null = null;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || ignore.has(entry.name)) continue;
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      if (depth <= 0) continue;
      const nested = newestUnder(full, ignore, depth - 1);
      if (nested && (!best || nested.mtime > best.mtime)) best = nested;
    } else {
      try {
        const m = statSync(full).mtime;
        if (!best || m > best.mtime) best = { path: full, mtime: m };
      } catch {
        /* vanished mid-scan */
      }
    }
  }
  return best;
}

/**
 * Liveness comes from side signals - tool logs, test results, source mtimes - never from the
 * transcript. It streams now (D-040), so it would tick over; it would also tick over for an agent
 * narrating a retry loop it never escapes. An mtime moves only when something was done.
 */
export function newestSignal(
  { projectRoot, liveness, livenessIgnore }: Pick<MilestonerConfig, "projectRoot" | "liveness" | "livenessIgnore">,
  depth = 6,
): LivenessSignal | null {
  const ignore = new Set(livenessIgnore);
  let best: LivenessSignal | null = null;
  for (const entry of liveness) {
    const full = resolveFrom(projectRoot, entry);
    let candidate: LivenessSignal | null = null;
    try {
      candidate = statSync(full).isDirectory() ? newestUnder(full, ignore, depth) : { path: full, mtime: statSync(full).mtime };
    } catch {
      continue;
    }
    if (candidate && (!best || candidate.mtime > best.mtime)) best = candidate;
  }
  if (best) best = { ...best, path: relative(projectRoot, best.path) || best.path };
  return best;
}

export function writePulse(pulsePath: string, pulse: Pulse): void {
  writeJsonAtomic(pulsePath, pulse);
}

export function readPulse(pulsePath: string): Pulse | null {
  return readJsonIfExists<Pulse>(pulsePath);
}

export function clearPulse(pulsePath: string): void {
  removeIfExists(pulsePath);
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
