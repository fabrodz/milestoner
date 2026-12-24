import { readJson } from "./util/fs.js";
import type { AgentConfig, MilestonerConfig } from "./types.js";

export function defaultConfig(run: string, projectRoot: string): MilestonerConfig {
  return {
    run,
    projectRoot,
    maxAttempts: 3,
    retryDelaySeconds: 15,
    agent: {
      command: "claude",
      // stream-json is what makes the panel's live transcript live: with the default text format a
      // headless `claude -p` writes nothing at all until it exits. --verbose is not optional, the
      // CLI refuses the combination without it. See D-040 for what it costs the infra rules.
      args: ["-p", "{{kickoff}}", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"],
      modelArgs: ["--model", "{{model}}"],
      model: null,
      env: {},
    },
    fallbackAgents: [],
    models: {},
    infra: {
      deathSeconds: 90,
      tinyTranscriptBytes: 500,
      crashTranscriptBytes: 100,
      maxRetries: 30,
      usageLimitWaitSeconds: 600,
      genericWaitSeconds: 60,
      usageLimitPatterns: ["session limit", "usage limit", "rate limit", "429"],
      infraFailurePatterns: ["stream disconnected", "connection refused", "econnrefused", "authentication failed", "not logged in"],
    },
    session: { idleMinutes: 60, maxMinutes: null },
    liveness: [],
    livenessIgnore: ["node_modules", "dist", "obj", "bin"],
    environment: { attendCommand: null, attendSeconds: 120 },
    verify: { command: null, milestones: {}, requireTag: true, timeoutSeconds: 1800 },
    budget: { sessionUsd: null, runUsd: null },
  };
}

const REQUIRED = ["run", "agent", "infra"] as const;

export function loadConfig(configPath: string, projectRoot: string): MilestonerConfig {
  return mergeConfig(readJson<Partial<MilestonerConfig>>(configPath), configPath, projectRoot);
}

/**
 * The checks and the defaulting, over a document that need not have come from disk: the panel's
 * config editor validates what was typed into it by running it through exactly this, so a write it
 * accepts is one the next `loadConfig` will accept too. `configPath` only names the file in errors.
 */
export function mergeConfig(raw: Partial<MilestonerConfig>, configPath: string, projectRoot: string): MilestonerConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${configPath}: must be a JSON object`);
  }
  for (const key of REQUIRED) {
    if (raw[key] === undefined) throw new Error(`${configPath}: missing required field "${key}"`);
  }
  const base = defaultConfig(String(raw.run), projectRoot);
  const livenessIgnore: unknown = raw.livenessIgnore ?? base.livenessIgnore;
  if (!isFolderNameList(livenessIgnore)) {
    throw new Error(`${configPath}: "livenessIgnore" must be a list of folder names, not paths`);
  }
  const isObject = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (raw.session !== undefined && !isObject(raw.session)) throw new Error(`${configPath}: "session" must be an object`);
  const session = { ...base.session, ...raw.session };
  for (const key of ["idleMinutes", "maxMinutes"] as const) {
    const minutes: unknown = session[key];
    if (minutes !== null && (typeof minutes !== "number" || !(minutes > 0))) {
      throw new Error(`${configPath}: "session.${key}" must be a positive number or null`);
    }
  }
  if (raw.verify !== undefined && !isObject(raw.verify)) throw new Error(`${configPath}: "verify" must be an object`);
  if (raw.verify?.milestones !== undefined && !isObject(raw.verify.milestones)) {
    throw new Error(`${configPath}: "verify.milestones" must be an object of milestone id to command`);
  }
  const verify = { ...base.verify, ...raw.verify, milestones: { ...raw.verify?.milestones } };
  const commandOk = (c: unknown) => c === null || (typeof c === "string" && c.trim() !== "");
  if (!commandOk(verify.command)) throw new Error(`${configPath}: "verify.command" must be a command line or null`);
  for (const [id, c] of Object.entries(verify.milestones)) {
    if (!commandOk(c)) throw new Error(`${configPath}: "verify.milestones.${id}" must be a command line or null`);
  }
  if (typeof verify.requireTag !== "boolean") throw new Error(`${configPath}: "verify.requireTag" must be true or false`);
  if (typeof verify.timeoutSeconds !== "number" || !(verify.timeoutSeconds > 0)) {
    throw new Error(`${configPath}: "verify.timeoutSeconds" must be a positive number`);
  }
  if (raw.budget !== undefined && !isObject(raw.budget)) throw new Error(`${configPath}: "budget" must be an object`);
  const budget = { ...base.budget, ...raw.budget };
  for (const key of ["sessionUsd", "runUsd"] as const) {
    const cap: unknown = budget[key];
    if (cap !== null && !(typeof cap === "number" && Number.isFinite(cap) && cap > 0)) {
      throw new Error(`${configPath}: "budget.${key}" must be a positive number of US dollars or null`);
    }
  }
  return {
    ...base,
    ...raw,
    run: String(raw.run),
    projectRoot,
    agent: { ...base.agent, ...raw.agent },
    fallbackAgents: (raw.fallbackAgents ?? []).map((a) => ({ ...base.agent, ...a })),
    models: { ...base.models, ...raw.models },
    infra: { ...base.infra, ...raw.infra },
    session,
    liveness: raw.liveness ?? base.liveness,
    livenessIgnore,
    environment: { ...base.environment, ...raw.environment },
    verify,
    budget,
  };
}

function isFolderNameList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string" && /^[^\\/]+$/.test(name));
}

/** The command that checks a `done` on this milestone, or null when none applies. */
export function resolveVerifyCommand(config: MilestonerConfig, milestoneId: string): string | null {
  const own = config.verify.milestones;
  const line = Object.hasOwn(own, milestoneId) ? own[milestoneId] : config.verify.command;
  return line ? renderTemplate(line, { milestoneId, run: config.run }) : null;
}

/** Substitute {{placeholders}}; an unknown placeholder is left as-is so it is visible in the log. */
export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => vars[name] ?? match);
}

export function buildAgentArgs(agent: AgentConfig, vars: Record<string, string>, model?: string | null): string[] {
  // `null` is a caller saying "no model", not "use the agent's own"; only an absent argument means that.
  const chosen = model === undefined ? agent.model : model;
  const args = agent.args.map((a) => renderTemplate(a, vars));
  if (chosen) {
    args.push(...agent.modelArgs.map((a) => renderTemplate(a, { ...vars, model: chosen })));
  }
  return args;
}

/** The run-level override beats the milestone's entry in `models`, which beats the agent's own. */
export function resolveModel(config: MilestonerConfig, milestoneId: string, override?: string | null): string | null {
  return override ?? config.models[milestoneId] ?? config.agent.model;
}
