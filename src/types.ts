export type MilestoneStatus = "pending" | "in_progress" | "done" | "blocked";

export interface Diagnosis {
  symptom: string;
  tried: string[];
  userAction: string;
}

export interface AttemptRecord {
  attempt: number;
  startedAt: string;
  endedAt: string;
  seconds: number;
  exitCode: number | null;
  transcript: string;
  outcome: "done" | "blocked" | "incomplete" | "infra-failure";
  detail?: string;
  /** First line of the steering in force when this attempt launched, if any. */
  steering?: string;
  /** Which agent ran it. Without this a run that rotated agents cannot be read back. */
  agent?: string;
  /** The model resolved for this attempt, whatever the agent - a config string, not one this
   *  engine interprets. Absent means none was passed, so the agent ran on its own default. */
  model?: string | null;
  /** The agent's own estimate at list price, not a bill. Null or absent when it reported none. */
  costUsd?: number | null;
}

export interface Milestone {
  id: string;
  title: string;
  prompt: string;
  status: MilestoneStatus;
  attempts: number;
  startedAt?: string | null;
  finishedAt?: string | null;
  evidence: string[];
  diagnosis?: Diagnosis | null;
  history: AttemptRecord[];
}

export interface RunState {
  run: string;
  createdAt: string;
  runComplete: boolean;
  /** Bumped on every write. Lets a reader tell "nothing changed" from "changed back". */
  rev: number;
  milestones: Milestone[];
}

export interface AgentConfig {
  /** Shown in logs, the attempt history and the report. Defaults to the command. */
  name?: string;
  /** Executable to spawn. The whole invocation is a config string from day one so a
   *  second agent (Cursor, Codex) only needs a config change, not an engine change. */
  command: string;
  /** Argument template. Placeholders: {{kickoff}} {{promptFile}} {{milestoneId}} {{projectRoot}} {{milestonerDir}} {{model}} */
  args: string[];
  /** Extra args appended only when `model` is set. */
  modelArgs: string[];
  model: string | null;
  /** Extra args appended only when a spend cap applies, with {{budget}}. Known for `claude`; any
   *  other agent needs its own, or the cap cannot reach it. */
  budgetArgs?: string[];
  env: Record<string, string>;
}

export interface InfraConfig {
  /** A session dying faster than this with a tiny transcript is infrastructure, not work. */
  deathSeconds: number;
  tinyTranscriptBytes: number;
  /**
   * Below this transcript size a session that wrote no result.json is a crash at any duration:
   * there is nothing in it to grade, so there is nothing to charge. Keep it well under
   * tinyTranscriptBytes, which stays bounded by deathSeconds.
   */
  crashTranscriptBytes: number;
  maxRetries: number;
  usageLimitWaitSeconds: number;
  genericWaitSeconds: number;
  /** Case-insensitive substrings that mark a usage/rate limit in the transcript. */
  usageLimitPatterns: string[];
  /**
   * Case-insensitive substrings that mark an agent or backend failure which is not a usage limit:
   * a model endpoint that never answered, an expired login, a dropped stream. Same refund as a
   * usage limit, but the short wait: there is no announced reset to sit out.
   */
  infraFailurePatterns: string[];
}

/** When the engine ends a session itself. Null turns a limit off. Time the machine spent asleep does
 *  not count, so a laptop that suspends does not wake up to a killed session. */
export interface SessionLimits {
  /** Minutes with no transcript output and no change under `liveness`. */
  idleMinutes: number | null;
  /** Minutes a session may run at all. */
  maxMinutes: number | null;
}

export interface MilestonerConfig {
  run: string;
  projectRoot: string;
  maxAttempts: number;
  retryDelaySeconds: number;
  agent: AgentConfig;
  /**
   * Tried in order when `agent` is unavailable: out of quota, or failing for a reason the infra
   * rules recognise. Empty means the runner waits the limit out instead, which is the old behaviour.
   */
  fallbackAgents: AgentConfig[];
  /**
   * Model per milestone id, for the primary agent only: `{ "M03": "opus" }`. A cheap model for the
   * mechanical milestones and a stronger one for the hard ones is a choice made when the run is
   * planned. `--model` overrides the whole map; a fallback agent keeps its own `model`, because
   * model names are not interchangeable across agents.
   */
  models: Record<string, string>;
  infra: InfraConfig;
  session: SessionLimits;
  /** Paths (relative to projectRoot) whose mtime proves the run is alive. The transcript is never
   *  one: it streams (D-040), but it streams for a stuck agent too. */
  liveness: string[];
  /** Folder names the scan of a watched directory never enters, at any depth. Replaces the default
   *  list rather than adding to it, so a project with real source in `bin` can drop that name. */
  livenessIgnore: string[];
  environment: EnvironmentConfig;
  verify: VerifyConfig;
  budget: BudgetConfig;
}

/** Spend caps in US dollars, against the cost the agent reports. Null is no cap (D-043). */
export interface BudgetConfig {
  /** One session. Reaching it without a result blocks the milestone rather than retrying it. */
  sessionUsd: number | null;
  /** Every session in this run's history. Reaching it stops the run with the milestone pending. */
  runUsd: number | null;
}

/**
 * What the engine checks itself before it believes a `done`: the session's evidence lines are its
 * word, these are not (D-041).
 */
export interface VerifyConfig {
  /** Shell command run in the project root after a `done` claim; exit 0 confirms it. `{{milestoneId}}`
   *  and `{{run}}` are substituted. Null runs nothing. */
  command: string | null;
  /** Per milestone id, replaces `command` for that milestone; null skips the command for it. */
  milestones: Record<string, string | null>;
  /** In a git repository, a `done` milestone must have the tag `<run>-<id>` its Exit section names. */
  requireTag: boolean;
  timeoutSeconds: number;
}

export interface EnvironmentConfig {
  /**
   * The environment adapter: a command that unsticks a host-bound environment (refocus a window,
   * dismiss a native modal, restart a tool server). Run by `milestoner attend`, which is the only
   * environment intervention the supervisor is allowed to make. `{{seconds}}` is substituted.
   */
  attendCommand: string | null;
  attendSeconds: number;
}

export interface MilestoneResult {
  milestone: string;
  status: "done" | "blocked" | "incomplete";
  evidence?: string[];
  diagnosis?: Diagnosis | null;
  notes?: string;
}

export interface Pulse {
  pid: number;
  run: string;
  startedAt: string;
  milestoneId: string | null;
  attempt: number | null;
  sessionStartedAt: string | null;
  /** The agent process, so a supervisor can kill a hung session without touching the runner. */
  agentPid: number | null;
  /** Name of the agent currently in use, when the run has fallbacks configured. */
  agent?: string | null;
  /** The model resolved for the session in progress, whatever the agent. Null means the agent's
   *  own default, which this engine cannot see. */
  model?: string | null;
  transcript: string | null;
  lastEvent: string;
  lastEventAt: string;
}

/** Written by `milestoner kill` so the runner grades a deliberate kill as work, not infrastructure. */
export interface KillMarker {
  milestoneId: string;
  agentPid: number;
  at: string;
  reason: string;
}
