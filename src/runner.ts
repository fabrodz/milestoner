import { appendFileSync } from "node:fs";
import { join, relative } from "node:path";
import { benchAndRotate, createPool, currentAgent, hasFallbacks } from "./agents.js";
import { collectLintInput, gatingFindings, lintTotals, renderFindings } from "./commands/lint.js";
import { buildAgentArgs, renderTemplate, resolveModel } from "./config.js";
import { budgetArgsOf, formatUsd, readSessionCost, runCost, sessionCap } from "./cost.js";
import { criterionCount, lintRun } from "./lint.js";
import { registryPath, type Layout } from "./paths.js";
import { newestSignal, clearPulse, writePulse } from "./pulse.js";
import { deregisterRun, registerRun } from "./registry.js";
import { archiveResult, gradeResult, readResult, type Verdict } from "./result.js";
import { classifyInfraFailure, readTranscriptEvidence, runSession } from "./session.js";
import { ensureGlobalPanel, openPanel, panelUrl } from "./server/global.js";
import { projectScope, startRunPanel, type PanelHandle } from "./server/panel.js";
import { readSteering, type Steering } from "./steering.js";
import { findMilestone, loadState, nextMilestone, normalizeState, restoreState, updateState } from "./state.js";
import type { AttemptRecord, KillMarker, Milestone, MilestonerConfig, RunState } from "./types.js";
import { confirmDone } from "./verify.js";
import { ensureDir, readJsonIfExists, readTextIfExists, removeIfExists } from "./util/fs.js";
import { color, fail, humanDuration, info, ok, step, warn } from "./util/log.js";
import { iso, sleep } from "./util/time.js";

export interface RunOptions {
  config: MilestonerConfig;
  layout: Layout;
  maxAttempts?: number;
  model?: string;
  /** Stop after the first milestone attempt instead of draining the run. */
  once?: boolean;
  milestoneId?: string;
  /** Skip the startup lint gate. The lint summary line is still written to run-log.md. */
  noLint?: boolean;
  /** Hard stop: kill the running session now, leave the milestone in_progress. */
  signal: AbortSignal;
  /** Graceful stop: let the current session finish and be graded, then launch nothing more. */
  stopSignal?: AbortSignal;
  /** Bring the web panel up alongside the run. It closes with the run and never fails it. */
  serve?: { port: number; write: boolean; token?: string };
  /**
   * The machine panel (D-032): make sure the daemon is up, print its URL, and maybe open the
   * browser. "auto" opens only when this run started the daemon - the first run opens the tab,
   * the ones that join just print where it is.
   */
  globalPanel?: { cliPath: string; port: number; write: boolean; open: "auto" | "always" | "never" };
}

export type RunExit = "complete" | "blocked" | "stopped" | "infra-exhausted" | "lint-refused" | "budget-exhausted";

const MAX_BACKOFF_SECONDS = 900;

/** Doubling, so maxRetries covers an outage of hours instead of its first half hour. A usage limit
 *  names its own wait. */
function infraWait(reason: string, waitSeconds: number, failures: number): number {
  if (reason === "usage-limit") return waitSeconds;
  return Math.max(waitSeconds, Math.min(MAX_BACKOFF_SECONDS, waitSeconds * 2 ** (failures - 1)));
}

function fileStamp(d = new Date()): string {
  // Milliseconds included: two sessions of one milestone in the same second would otherwise
  // share a transcript path, and the stream appends rather than truncates.
  return d.toISOString().replace(/[-:]/g, "").replace("T", "-").replace(".", "-").slice(0, 19);
}

const minutesToMs = (minutes: number | null) => (minutes === null ? null : minutes * 60_000);

function logEvent(layout: Layout, milestoneId: string, event: string, detail: string): void {
  ensureDir(layout.dir);
  appendFileSync(layout.runLog, `${iso()} | ${milestoneId} | ${event} | ${detail}\n`, "utf8");
}

/**
 * The startup lint gate (D-035): error findings on milestones this run may still execute refuse
 * the start; findings on done or blocked milestones never stop a resume, and warnings never block.
 * The summary line lands in run-log.md on every start, clean, gated or bypassed.
 */
function lintGate(config: MilestonerConfig, layout: Layout, bypass: boolean): boolean {
  const state = loadState(layout.state);
  const findings = lintRun(collectLintInput(config, layout, state));
  const { errors, summary } = lintTotals(findings);
  logEvent(layout, "-", "lint", bypass ? `${summary} (bypassed with --no-lint)` : summary);

  const gating = gatingFindings(state, findings);
  if (gating.length === 0 || bypass) {
    if (errors > 0 && bypass) warn(`lint: ${summary} - starting anyway (--no-lint)`);
    return true;
  }

  fail(`refusing to start: ${summary}, with error-level findings on pending milestones`);
  renderFindings(state.run, state.milestones, findings);
  console.log(`\n${color.red(summary)}\n`);
  console.log(`fix the prompts (\`milestoner lint\` re-checks them), or start anyway with \`milestoner run --no-lint\`.\n`);
  return false;
}

export function buildKickoff(
  config: MilestonerConfig,
  layout: Layout,
  milestone: Milestone,
  steering: Steering | null,
): string {
  const rel = (p: string) => relative(config.projectRoot, p).replaceAll("\\", "/");
  const contract =
    `{"milestone":"${milestone.id}","status":"done"|"blocked",` +
    `"evidence":["one line per acceptance criterion, how it was verified"],` +
    `"diagnosis":{"symptom":"","tried":[""],"userAction":""},"notes":""}`;
  const lines = [
    `You are executing exactly one milestone of the autonomous run "${config.run}".`,
    `Working directory: ${config.projectRoot}.`,
    `First read ${rel(layout.protocol)} and follow it exactly.`,
    `Then execute the milestone defined in ${rel(join(layout.prompts, milestone.prompt))} (id ${milestone.id}).`,
    `When you are finished, write your verdict to ${rel(layout.result)} as JSON: ${contract}.`,
    `"done" requires written evidence for every acceptance criterion; "blocked" requires a diagnosis.`,
    `Do not edit state.json, the engine owns it. Do not start any other milestone.`,
  ];

  // Inlined for the reason steering is: a retry that never learns why the last claim was refused
  // repeats it. Infrastructure records are skipped, they say nothing about the work.
  const graded = milestone.history.filter((h) => h.outcome !== "infra-failure").at(-1);
  if (graded?.outcome === "incomplete" && graded.detail) {
    lines.push(`Attempt ${graded.attempt} of this milestone was graded incomplete: ${graded.detail}. Resolve that before you write the result again.`);
  }
  const kickoff = lines.join(" ");

  if (!steering) return kickoff;

  // Inlined rather than referenced by path: a correction the session never opens is not steering.
  return [
    kickoff,
    "",
    `STEERING from the user, written after this run started (${rel(layout.steering)}).`,
    `It overrides the milestone prompt wherever they conflict, and it does not license`,
    `dropping an acceptance criterion. If it makes the milestone impossible, report blocked.`,
    "",
    steering.text,
  ].join("\n");
}

function applyVerdict(
  state: RunState,
  milestoneId: string,
  record: AttemptRecord,
  verdict: Verdict,
  maxAttempts: number,
): void {
  const m = findMilestone(state, milestoneId);
  if (!m) return;
  m.history.push(record);
  if (verdict.evidence.length > 0) m.evidence = verdict.evidence;
  if (verdict.diagnosis) m.diagnosis = verdict.diagnosis;

  if (verdict.outcome === "done") {
    m.status = "done";
    m.finishedAt = record.endedAt;
    m.diagnosis = null;
    return;
  }
  m.attempts += 1;
  if (verdict.outcome === "blocked") {
    m.status = "blocked";
    return;
  }
  m.status = m.attempts >= maxAttempts ? "blocked" : "pending";
}

export async function run(options: RunOptions): Promise<RunExit> {
  const { config, layout, signal } = options;
  const stopping = () => signal.aborted || options.stopSignal?.aborted === true;
  const anySignal = options.stopSignal ? AbortSignal.any([signal, options.stopSignal]) : signal;
  const maxAttempts = options.maxAttempts ?? config.maxAttempts;

  // Before any session, any state change and any panel: a run that fails the gate never started.
  if (!lintGate(config, layout, options.noLint === true)) return "lint-refused";

  ensureDir(layout.logs);
  ensureDir(layout.results);

  const pool = createPool(config);
  if (hasFallbacks(pool)) {
    info(`agents: ${pool.slots.map((s) => s.name).join(" -> ")} (fallback on infrastructure failure)`);
  }

  if (config.budget.sessionUsd !== null || config.budget.runUsd !== null) {
    for (const slot of pool.slots.filter((s) => budgetArgsOf(s.agent).length === 0)) {
      warn(`budget: ${slot.name} has no "budgetArgs", so nothing can stop one of its sessions at the cap`);
    }
  }

  let infraRetries = 0;
  const startedAt = iso();
  const registry = registryPath();
  const identity = { pid: process.pid, run: config.run, projectRoot: config.projectRoot, startedAt };

  let agentPid: number | null = null;
  let transcriptPath: string | null = null;
  let currentModel: string | null = null;

  const pulse = (milestone: Milestone | null, attempt: number | null, sessionStartedAt: string | null, event: string) => {
    // Refreshed here rather than on its own schedule, so `runs` and `status` can never disagree
    // about whether this runner is still moving.
    registerRun(registry, identity);
    writePulse(layout.pulse, {
      pid: process.pid,
      run: config.run,
      startedAt,
      milestoneId: milestone?.id ?? null,
      attempt,
      sessionStartedAt,
      agentPid,
      agent: hasFallbacks(pool) ? currentAgent(pool).name : null,
      model: currentModel,
      transcript: transcriptPath,
      lastEvent: event,
      lastEventAt: iso(),
    });
  };

  let panel: PanelHandle | null = null;

  // Re-checked on every loop pass, not only on start: a machine panel that died overnight comes
  // back with the next milestone instead of staying down until someone launches a new run.
  let panelTried = false;
  let panelAnnounced = false;
  const ensurePanel = async () => {
    if (!options.globalPanel) return;
    const wanted = options.globalPanel;
    const first = !panelTried;
    panelTried = true;
    const ensured = await ensureGlobalPanel({ cliPath: wanted.cliPath, port: wanted.port, write: wanted.write });
    if (!ensured) {
      if (first) warn("the machine panel could not be started - the run continues without it");
      return;
    }
    if (!panelAnnounced || ensured.spawned) {
      info(`panel      ${color.bold(panelUrl(ensured.info))}${ensured.spawned ? "  (machine panel, stays up while runs are alive)" : ""}`);
    }
    panelAnnounced = true;
    if (first && (wanted.open === "always" || (wanted.open === "auto" && ensured.spawned))) {
      await openPanel(ensured.info);
    }
  };

  try {
    registerRun(registry, identity);
    if (options.serve) {
      panel = await startRunPanel({ scope: projectScope(config, layout), ...options.serve });
    }
    await ensurePanel();
    for (;;) {
      if (stopping()) return "stopped";
      await ensurePanel();
      const state = loadState(layout.state);

      if (state.runComplete) {
        step(`RUN COMPLETE (${state.run})`);
        return "complete";
      }

      const next = options.milestoneId ? findMilestone(state, options.milestoneId) : nextMilestone(state);
      if (!next) {
        if (options.milestoneId) {
          fail(`no milestone with id "${options.milestoneId}"`);
          return "stopped";
        }
        updateState(layout.dir, layout.state, (s) => {
          s.runComplete = true;
        });
        step(`RUN COMPLETE (${state.run}) - all milestones done`);
        logEvent(layout, "-", "run-complete", `${state.milestones.length} milestones`);
        return "complete";
      }

      if (next.status === "done") {
        ok(`${next.id} is already done`);
        return "complete";
      }

      if (next.status === "blocked") {
        step(`BLOCKED at ${next.id}`);
        if (next.diagnosis) {
          console.log(`  symptom:     ${next.diagnosis.symptom}`);
          if (next.diagnosis.tried.length) console.log(`  tried:       ${next.diagnosis.tried.join(" | ")}`);
          console.log(`  user action: ${color.bold(next.diagnosis.userAction)}`);
        } else {
          console.log(`  no diagnosis was written; read the last transcript in ${relative(config.projectRoot, layout.logs)}`);
        }
        console.log(`  resume with: milestoner unblock ${next.id}`);
        pulse(next, next.attempts, null, "blocked");
        return "blocked";
      }

      if (next.attempts >= maxAttempts) {
        warn(`${next.id} exhausted ${maxAttempts} attempts - marking blocked`);
        updateState(layout.dir, layout.state, (s) => {
          const m = findMilestone(s, next.id);
          if (m) m.status = "blocked";
        });
        logEvent(layout, next.id, "attempts-exhausted", `${next.attempts}/${maxAttempts}`);
        continue;
      }

      const spent = runCost(state);
      const { runUsd } = config.budget;
      if (runUsd !== null && spent.usd >= runUsd) {
        const detail = `${formatUsd(spent.usd)} spent of ${formatUsd(runUsd)}`;
        step(`BUDGET REACHED before ${next.id} - ${detail}`);
        console.log(`  resume with: raise "budget.runUsd" in .milestoner/config.json, then milestoner run`);
        logEvent(layout, next.id, "budget-exhausted", detail);
        return "budget-exhausted";
      }
      const cap = sessionCap(config.budget, spent.usd);

      const attempt = next.attempts + 1;
      const launched = updateState(layout.dir, layout.state, (s) => {
        const m = findMilestone(s, next.id);
        if (!m) return;
        m.status = "in_progress";
        m.startedAt = m.startedAt ?? iso();
      });
      // Through JSON once, so it compares equal to the file it is checked against after the session.
      const before = normalizeState(JSON.parse(JSON.stringify(launched)) as Record<string, unknown>);

      // A leftover drop box from an interrupted session would be graded as this attempt's result.
      removeIfExists(layout.result);
      removeIfExists(layout.kill);
      agentPid = null;

      const transcript = join(layout.logs, `${next.id}-${fileStamp()}.log`);
      transcriptPath = relative(config.projectRoot, transcript);
      const promptFile = join(layout.prompts, next.prompt);
      // Counted from the prompt the session is launched against, not from whatever it says at the end.
      const criteria = criterionCount(readTextIfExists(promptFile));
      const steering = readSteering(layout.steering);
      const active = currentAgent(pool);

      // Resolved here rather than once at startup: the model can change with the milestone. The
      // primary slot alone takes the override and the map; a fallback carries its own model.
      const model = pool.index === 0 ? resolveModel(config, next.id, options.model) : active.agent.model;
      currentModel = model;
      const args = buildAgentArgs(
        active.agent,
        {
          kickoff: buildKickoff(config, layout, next, steering),
          promptFile,
          milestoneId: next.id,
          projectRoot: config.projectRoot,
          milestonerDir: layout.dir,
          model: model ?? "",
        },
        model,
      );
      if (cap.usd !== null) {
        args.push(...budgetArgsOf(active.agent).map((a) => renderTemplate(a, { budget: cap.usd!.toFixed(4) })));
      }

      step(`${next.id} - ${next.title}  (attempt ${attempt}/${maxAttempts})`);
      info(`prompt     ${relative(config.projectRoot, promptFile)}`);
      info(`transcript ${relative(config.projectRoot, transcript)}`);
      if (steering) info(`steering   ${color.bold(steering.headline)}`);
      if (hasFallbacks(pool)) info(`agent      ${color.bold(active.name)}`);
      if (model) info(`model      ${color.bold(model)}`);
      const sessionStartedAt = iso();
      pulse(next, attempt, sessionStartedAt, "session-launched");
      logEvent(
        layout,
        next.id,
        "launch",
        `attempt ${attempt}/${maxAttempts}, agent ${active.name}${model ? `, model ${model}` : ""}${steering ? `, steering: ${steering.headline}` : ""}`,
      );

      const outcome = await runSession({
        command: active.agent.command,
        args,
        cwd: config.projectRoot,
        env: active.agent.env,
        transcript,
        signal,
        limits: {
          idleMs: minutesToMs(config.session.idleMinutes),
          maxMs: minutesToMs(config.session.maxMinutes),
          signal: () => {
            const live = newestSignal(config);
            return live ? `${live.path}@${live.mtime.getTime()}` : null;
          },
        },
        onSpawn: (pid) => {
          agentPid = pid ?? null;
          pulse(next, attempt, sessionStartedAt, "session-launched");
        },
        onTick: (elapsed) => {
          const live = newestSignal(config);
          const age = live ? `, newest signal ${humanDuration(Date.now() - live.mtime.getTime())} old (${live.path})` : "";
          info(color.dim(`  ${next.id} running ${humanDuration(elapsed)}${age}`));
          pulse(next, attempt, sessionStartedAt, `running ${humanDuration(elapsed)}`);
        },
      });

      const undone = restoreState(layout.dir, layout.state, before, next.id);
      if (undone.length > 0) {
        warn(`the session changed state.json, which the engine owns - put back: ${undone.join(", ")}`);
        logEvent(layout, next.id, "state-restored", undone.join(", "));
      }

      // Only a hard stop skips grading: a session that ran to the end has a verdict worth keeping.
      if (signal.aborted) {
        warn("killed - leaving the milestone in_progress");
        logEvent(layout, next.id, "interrupted", `killed after ${humanDuration(outcome.ms)}`);
        return "stopped";
      }

      const seconds = outcome.ms / 1000;
      info(`session ended (exit ${outcome.exitCode ?? outcome.signal}, ${humanDuration(outcome.ms)}, ${outcome.bytes} B transcript)`);

      if (outcome.stopped) {
        warn(`the engine ended the session: ${outcome.stopped}`);
        logEvent(layout, next.id, "session-stopped", outcome.stopped);
      }
      if (outcome.leftover) {
        warn("the agent exited but left a process running that still held its output - not waiting for it");
        logEvent(layout, next.id, "leftover-process", "the agent exited, something it started did not");
      }

      const rawResult = readResult(layout.result);
      const cost = readSessionCost(transcript);
      if (cost.usd !== null) info(`cost       ${formatUsd(cost.usd)} (estimate), run ${formatUsd(spent.usd + cost.usd)}`);

      // A supervisor kill is an intervention against work that was going nowhere: it consumes the
      // attempt, even though the session looks like an infrastructure death from the outside.
      const killed = readJsonIfExists<KillMarker>(layout.kill);
      removeIfExists(layout.kill);
      if (killed && killed.milestoneId === next.id) {
        warn(`session was killed by a supervisor: ${killed.reason}`);
        logEvent(layout, next.id, "killed", killed.reason);
      }

      // Read only when the verdict can use it: a killed session is not classified, and a
      // stream-json transcript is the whole file in memory.
      const evidence = killed || outcome.stopped || cost.hitCap ? null : readTranscriptEvidence(transcript);
      const infra = evidence
        ? classifyInfraFailure(
            {
              seconds,
              bytes: outcome.bytes,
              workBytes: evidence.bytes,
              usageLimit: evidence.usageLimit,
              apiError: evidence.apiError,
              text: evidence.text,
              wroteResult: rawResult !== null,
            },
            config.infra,
          )
        : null;

      if (infra) {
        infraRetries += 1;

        // Record and hand the milestone back as pending first: whatever happens next, a relaunch
        // must find a clean entry point rather than a milestone stuck in_progress.
        updateState(layout.dir, layout.state, (back) => {
          const m = findMilestone(back, next.id);
          if (!m) return;
          m.status = "pending";
          m.history.push({
            attempt,
            startedAt: sessionStartedAt,
            endedAt: iso(),
            seconds: Math.round(seconds),
            exitCode: outcome.exitCode,
            transcript: relative(config.projectRoot, transcript),
            outcome: "infra-failure",
            detail: `${infra.reason}: ${infra.detail}`,
            steering: steering?.headline,
            agent: active.name,
            model,
            costUsd: cost.usd,
          });
        });
        if (infraRetries > config.infra.maxRetries) {
          logEvent(layout, next.id, `infra:${infra.reason}`, infra.detail);
          fail(`too many infrastructure failures (${infraRetries}) - giving up`);
          logEvent(layout, next.id, "infra-exhausted", `${infraRetries} consecutive`);
          return "infra-exhausted";
        }

        // The failing agent is benched for as long as the failure says it is unusable - until the
        // announced reset for a usage limit - and the run continues on whoever is free.
        const rotation = benchAndRotate(pool, infraWait(infra.reason, infra.waitSeconds, infraRetries));
        logEvent(
          layout,
          next.id,
          `infra:${infra.reason}`,
          `${active.name}: ${infra.detail}; ${rotation.switched ? `switching to ${rotation.next.name}` : `wait ${rotation.waitSeconds}s`}`,
        );

        const budget = `attempt NOT consumed (${infraRetries}/${config.infra.maxRetries})`;
        if (rotation.switched && rotation.waitSeconds === 0) {
          warn(`${infra.reason}: ${infra.detail} - switching to ${color.bold(rotation.next.name)}, ${budget}`);
          pulse(next, attempt, null, `switched to ${rotation.next.name} after ${infra.reason}`);
          continue;
        }

        const target = rotation.switched ? ` then ${rotation.next.name}` : "";
        warn(
          `${infra.reason}: ${infra.detail} - waiting ${humanDuration(rotation.waitSeconds * 1000)}${target}, ${budget}`,
        );
        pulse(next, attempt, null, `waiting out ${infra.reason}`);
        await sleep(rotation.waitSeconds, anySignal);
        continue;
      }
      infraRetries = 0;

      let verdict = gradeResult(rawResult, next.id, criteria);
      if (outcome.stopped && !rawResult) {
        verdict = { ...verdict, warnings: [`the engine ended the session because ${outcome.stopped}`, ...verdict.warnings] };
      }

      // Retrying would spend the same cap again to be cut at the same place, so it goes to the user.
      // A session that wrote its result before the cap has a verdict, and is graded on it as usual.
      const cut = cost.hitCap && rawResult === null;
      const runCut = cut && cap.fromRun;
      if (cut) {
        const symptom = `the session reached its spend cap${cost.usd === null ? "" : ` at ${formatUsd(cost.usd)}`} before writing a result`;
        verdict = runCut
          ? { ...verdict, warnings: [`${symptom}; the cap was what was left of budget.runUsd`] }
          : {
              ...verdict,
              outcome: "blocked",
              warnings: [symptom],
              diagnosis: {
                symptom,
                tried: [],
                userAction: `Raise the session cap ("budget.sessionUsd") or split ${next.id}, then run \`milestoner unblock ${next.id}\`. Work it left uncommitted is still in the tree.`,
              },
            };
      }

      if (verdict.outcome === "done") {
        // The session is gone and its pid may be recycled: nothing a `kill` could reach now is it.
        agentPid = null;
        pulse(next, attempt, sessionStartedAt, "verifying");
        const check = await confirmDone(config, next.id, transcript.replace(/\.log$/, ".verify.log"), signal);
        if (signal.aborted) {
          warn("killed while verifying - leaving the milestone in_progress");
          logEvent(layout, next.id, "interrupted", "killed while verifying a done claim");
          return "stopped";
        }
        if (check.confirmed) {
          if (check.checks.length > 0) logEvent(layout, next.id, "verified", check.checks.join(", "));
        } else {
          logEvent(layout, next.id, "verify-failed", check.reason);
          verdict = { ...verdict, outcome: "incomplete", warnings: [...verdict.warnings, check.reason] };
        }
      }
      for (const w of verdict.warnings) warn(`  ${w}`);
      if (rawResult) archiveResult(layout.result, layout.results, next.id, attempt);

      const record: AttemptRecord = {
        attempt,
        startedAt: sessionStartedAt,
        endedAt: iso(),
        seconds: Math.round(seconds),
        exitCode: outcome.exitCode,
        transcript: relative(config.projectRoot, transcript),
        outcome: verdict.outcome,
        detail: verdict.warnings.join("; ") || undefined,
        steering: steering?.headline,
        agent: active.name,
        model,
        costUsd: cost.usd,
      };

      const after = updateState(layout.dir, layout.state, (s) => {
        applyVerdict(s, next.id, record, verdict, maxAttempts);
        if (!runCut) return;
        // The run ran out of money, not the milestone out of chances.
        const m = findMilestone(s, next.id);
        if (!m) return;
        m.attempts = next.attempts;
        m.status = "pending";
      });
      logEvent(
        layout,
        next.id,
        verdict.outcome,
        `attempt ${attempt}, ${Math.round(seconds)}s${record.detail ? `, ${record.detail}` : ""}`,
      );

      if (runCut) {
        step(`BUDGET REACHED during ${next.id} - attempt not charged`);
        console.log(`  resume with: raise "budget.runUsd" in .milestoner/config.json, then milestoner run`);
        logEvent(layout, next.id, "budget-exhausted", `${formatUsd(runCost(after).usd)} spent of ${formatUsd(runUsd!)}`);
        return "budget-exhausted";
      }

      if (verdict.outcome === "done") {
        ok(`${next.id} DONE - ${verdict.evidence.length} evidence line(s)`);
      } else if (verdict.outcome === "blocked") {
        warn(`${next.id} reported blocked`);
      } else {
        warn(`${next.id} incomplete - retrying`);
      }

      if (options.once) return findMilestone(after, next.id)?.status === "blocked" ? "blocked" : "stopped";
      if (stopping()) {
        warn("stopping as requested - the run resumes with `milestoner run`");
        return "stopped";
      }
      if (verdict.outcome !== "done") await sleep(config.retryDelaySeconds, anySignal);
    }
  } finally {
    // One `finally` for all three, so the registry entry, the pulse and the panel cannot survive
    // each other: a URL still answering after the run ended describes a run that is not there.
    clearPulse(layout.pulse);
    deregisterRun(registry, config.projectRoot, process.pid);
    if (panel) await panel.close();
  }
}
