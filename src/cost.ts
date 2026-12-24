import { basename } from "node:path";
import { parseEvent } from "./transcript.js";
import type { AgentConfig, AttemptRecord, BudgetConfig, RunState } from "./types.js";
import { readTextIfExists } from "./util/fs.js";

export interface SessionCost {
  /** Null when the agent reported none: another agent, or a session cut before its closing event. */
  usd: number | null;
  /** The agent stopped itself because it reached its own spend cap. */
  hitCap: boolean;
}

export function readSessionCost(transcript: string): SessionCost {
  const lines = (readTextIfExists(transcript) ?? "").split("\n");
  // A session can close more than once, and the figure is a running total: the last one is the whole.
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (!line.includes('"result"')) continue;
    const event = parseEvent(line);
    if (event?.type !== "result") continue;
    return { usd: isCost(event.total_cost_usd) ? event.total_cost_usd : null, hitCap: event.subtype === "error_max_budget_usd" };
  }
  return { usd: null, hitCap: false };
}

function isCost(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function sumCost(attempts: AttemptRecord[]): { usd: number; unknown: number } {
  const known = attempts.map((a) => a.costUsd).filter(isCost);
  return { usd: known.reduce((sum, c) => sum + c, 0), unknown: attempts.length - known.length };
}

export function runCost(state: RunState): { usd: number; unknown: number } {
  return sumCost(state.milestones.flatMap((m) => m.history));
}

export function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** The session cap to launch with, and whether what is left of the run is what set it. */
export function sessionCap(budget: BudgetConfig, spent: number): { usd: number | null; fromRun: boolean } {
  const left = budget.runUsd === null ? null : Math.max(0.01, budget.runUsd - spent);
  if (left !== null && (budget.sessionUsd === null || left < budget.sessionUsd)) return { usd: left, fromRun: true };
  return { usd: budget.sessionUsd, fromRun: false };
}

/**
 * Only Claude Code's flag is known here. Guessing one for another agent would make every one of its
 * sessions die on an unknown argument, so it gets none until its config names it.
 */
export function budgetArgsOf(agent: AgentConfig): string[] {
  if (agent.budgetArgs) return agent.budgetArgs;
  const name = basename(agent.command.replaceAll("\\", "/")).replace(/\.(exe|cmd|bat)$/i, "");
  return name.toLowerCase() === "claude" ? ["--max-budget-usd", "{{budget}}"] : [];
}
