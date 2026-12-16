import { spawn, spawnSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { dirname, relative } from "node:path";
import { resolveVerifyCommand } from "./config.js";
import { KILL_GRACE_MS, terminateSessionTree } from "./session.js";
import type { MilestonerConfig } from "./types.js";
import { ensureDir } from "./util/fs.js";

const isWindows = process.platform === "win32";

/**
 * Null when there is no repository to ask, or no git to ask it with: the tag rule is a git rule,
 * and a project outside one never had a tag to promise.
 */
export function gitTagExists(projectRoot: string, tag: string): boolean | null {
  const inside = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: projectRoot, encoding: "utf8" });
  if (inside.status !== 0 || inside.stdout.trim() !== "true") return null;
  return spawnSync("git", ["rev-parse", "--quiet", "--verify", `refs/tags/${tag}`], { cwd: projectRoot }).status === 0;
}

export interface CommandRun {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  /** The shell itself could not be started. */
  launchFailed: boolean;
  timedOut: boolean;
  ms: number;
  /** The last line the command printed, for the one-line verdict. The whole output is in the log. */
  lastLine: string;
}

export function runVerifyCommand(options: {
  line: string;
  cwd: string;
  log: string;
  timeoutSeconds: number;
  signal?: AbortSignal;
  killGraceMs?: number;
}): Promise<CommandRun> {
  ensureDir(dirname(options.log));
  const out = createWriteStream(options.log, { flags: "a" });
  const started = Date.now();
  let tail = "";
  let timedOut = false;

  // A user-written command line, so the shell interprets it. Its own process group on POSIX for the
  // same reason as a session (D-026): `npm test` is a tree, and a timeout has to end all of it.
  const child = spawn(options.line, {
    cwd: options.cwd,
    shell: true,
    detached: !isWindows,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const collect = (chunk: Buffer) => {
    out.write(chunk);
    tail = (tail + chunk.toString("utf8")).slice(-4096);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);

  let escalation: NodeJS.Timeout | null = null;
  const stop = () => {
    const pid = child.pid;
    if (pid === undefined) return;
    terminateSessionTree(pid, "SIGTERM");
    if (isWindows) return;
    escalation = setTimeout(() => terminateSessionTree(pid, "SIGKILL"), options.killGraceMs ?? KILL_GRACE_MS);
    escalation.unref();
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, options.timeoutSeconds * 1000);
  options.signal?.addEventListener("abort", stop, { once: true });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (exitCode: number | null, signal: NodeJS.Signals | null, launchFailed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (escalation) clearTimeout(escalation);
      options.signal?.removeEventListener("abort", stop);
      out.end();
      const lastLine = tail.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
      resolve({ exitCode, signal, launchFailed, timedOut, ms: Date.now() - started, lastLine: lastLine.slice(0, 200) });
    };
    child.on("error", (err) => {
      if (!settled) out.write(`failed to launch: ${err.message}\n`);
      finish(null, null, true);
    });
    child.on("close", (code, signal) => finish(code, signal, false));
  });
}

export type DoneCheck =
  | { confirmed: true; checks: string[] }
  | { confirmed: false; reason: string };

/**
 * What the engine checks itself before it believes a `done` (D-041): the tag the milestone's Exit
 * section promises, then the configured command. The cheap check first, so a missing tag never
 * waits out a test suite.
 */
export async function confirmDone(
  config: MilestonerConfig,
  milestoneId: string,
  log: string,
  signal?: AbortSignal,
): Promise<DoneCheck> {
  const checks: string[] = [];

  if (config.verify.requireTag) {
    const tag = `${config.run}-${milestoneId}`;
    const exists = gitTagExists(config.projectRoot, tag);
    if (exists === false) {
      return { confirmed: false, reason: `claimed "done" but the git tag ${tag} does not exist - downgraded to incomplete` };
    }
    if (exists) checks.push(`tag ${tag}`);
  }

  const line = resolveVerifyCommand(config, milestoneId);
  if (!line) return { confirmed: true, checks };

  const result = await runVerifyCommand({ line, cwd: config.projectRoot, log, timeoutSeconds: config.verify.timeoutSeconds, signal });
  if (result.exitCode === 0 && !result.timedOut) return { confirmed: true, checks: [...checks, `\`${line}\``] };

  const at = relative(config.projectRoot, log).replaceAll("\\", "/");
  const how = result.timedOut
    ? `timed out after ${config.verify.timeoutSeconds}s`
    : result.launchFailed
      ? "could not be started"
      : result.exitCode === null
        ? `was killed by ${result.signal ?? "a signal"}`
        : `exited ${result.exitCode}`;
  const said = result.lastLine ? `, last line "${result.lastLine}"` : "";
  return { confirmed: false, reason: `claimed "done" but \`${line}\` ${how}${said} (log ${at}) - downgraded to incomplete` };
}
