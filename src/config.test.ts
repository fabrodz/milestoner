import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAgentArgs, defaultConfig, loadConfig, mergeConfig, renderTemplate, resolveModel, resolveVerifyCommand } from "./config.js";
import type { MilestonerConfig } from "./types.js";

test("placeholders are substituted, unknown ones stay visible", () => {
  assert.equal(renderTemplate("run {{id}} in {{root}}", { id: "M01", root: "/p" }), "run M01 in /p");
  assert.equal(renderTemplate("{{nope}}", {}), "{{nope}}");
});

test("model args are appended only when a model is configured", () => {
  const config = defaultConfig("t", "/p");
  const vars = { kickoff: "do M01", promptFile: "/p/.milestoner/prompts/M01.md", milestoneId: "M01", projectRoot: "/p", model: "" };
  assert.deepEqual(buildAgentArgs(config.agent, vars), ["-p", "do M01", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"]);

  config.agent.model = "claude-opus-5";
  assert.deepEqual(buildAgentArgs(config.agent, vars), ["-p", "do M01", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions", "--model", "claude-opus-5"]);
});

test("a different agent is only a config change", () => {
  const config = defaultConfig("t", "/p");
  config.agent = { command: "codex", args: ["exec", "--file", "{{promptFile}}"], modelArgs: [], model: null, env: {} };
  const args = buildAgentArgs(config.agent, { promptFile: "/p/M01.md", kickoff: "x", milestoneId: "M01", projectRoot: "/p", model: "" });
  assert.deepEqual(args, ["exec", "--file", "/p/M01.md"]);
});

test("a partial config keeps the defaults it does not mention", () => {
  const file = join(mkdtempSync(join(tmpdir(), "milestoner-")), "config.json");
  writeFileSync(file, JSON.stringify({ run: "partial", agent: { command: "codex" }, infra: { deathSeconds: 30 } }));
  const config = loadConfig(file, "/p");

  assert.equal(config.agent.command, "codex");
  assert.deepEqual(config.agent.args, defaultConfig("t", "/p").agent.args);
  assert.equal(config.infra.deathSeconds, 30);
  assert.equal(config.infra.maxRetries, 30);
  assert.equal(config.infra.crashTranscriptBytes, 100);
  assert.equal(config.environment.attendCommand, null);
  assert.equal(config.environment.attendSeconds, 120);
  assert.equal(config.projectRoot, "/p");
});

test("the per-milestone model map survives a partial config, and defaults to empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "milestoner-"));
  const withMap = join(dir, "with-map.json");
  writeFileSync(withMap, JSON.stringify({ run: "mapped", agent: { command: "claude" }, infra: {}, models: { M02: "opus", M03: "haiku" } }));
  assert.deepEqual(loadConfig(withMap, "/p").models, { M02: "opus", M03: "haiku" });

  const without = join(dir, "without-map.json");
  writeFileSync(without, JSON.stringify({ run: "unmapped", agent: { command: "claude" }, infra: {} }));
  assert.deepEqual(loadConfig(without, "/p").models, {});
  assert.deepEqual(defaultConfig("t", "/p").models, {});
});

test("resolveModel: the run override beats the map, which beats the agent's own model", () => {
  const config = defaultConfig("t", "/p");
  config.agent.model = "sonnet";
  config.models = { M02: "opus" };

  assert.equal(resolveModel(config, "M02"), "opus");
  assert.equal(resolveModel(config, "M01"), "sonnet");
  assert.equal(resolveModel(config, "M02", "haiku"), "haiku");
  assert.equal(resolveModel(config, "M01", "haiku"), "haiku");

  config.agent.model = null;
  assert.equal(resolveModel(config, "M01"), null);
});

test("buildAgentArgs takes an explicit model over the agent's own", () => {
  const config = defaultConfig("t", "/p");
  config.agent.model = "sonnet";
  const vars = { kickoff: "do M02", promptFile: "/p/M02.md", milestoneId: "M02", projectRoot: "/p", model: "opus" };

  assert.deepEqual(buildAgentArgs(config.agent, vars, "opus").slice(-2), ["--model", "opus"]);
  assert.deepEqual(buildAgentArgs(config.agent, vars).slice(-2), ["--model", "sonnet"]);
  assert.deepEqual(buildAgentArgs(config.agent, { ...vars, model: "" }, null), ["-p", "do M02", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"]);
});

test("livenessIgnore replaces the default list, and refuses anything that is not a folder name", () => {
  const raw = { run: "r", agent: defaultConfig("r", "/p").agent, infra: defaultConfig("r", "/p").infra };
  const merged = (livenessIgnore?: unknown) => mergeConfig({ ...raw, livenessIgnore } as Partial<MilestonerConfig>, "config.json", "/p").livenessIgnore;

  assert.deepEqual(merged(), defaultConfig("r", "/p").livenessIgnore);
  assert.deepEqual(merged(["Library", "Temp"]), ["Library", "Temp"]);
  assert.deepEqual(merged([]), []);
  for (const bad of ["Library", [1], [""], ["packages/api/bin"], ["Library\\"]]) {
    assert.throws(() => merged(bad), /"livenessIgnore" must be a list of folder names/, JSON.stringify(bad));
  }
});

test("session limits default to an idle hour, take null as off, and refuse anything else", () => {
  const raw = { run: "r", agent: defaultConfig("r", "/p").agent, infra: defaultConfig("r", "/p").infra };
  const merged = (session?: unknown) => mergeConfig({ ...raw, session } as Partial<MilestonerConfig>, "config.json", "/p").session;

  assert.deepEqual(merged(), { idleMinutes: 60, maxMinutes: null });
  assert.deepEqual(merged({ idleMinutes: null, maxMinutes: 240 }), { idleMinutes: null, maxMinutes: 240 });
  for (const bad of [5, { idleMinutes: 0 }, { maxMinutes: "60" }, { idleMinutes: -1 }]) {
    assert.throws(() => merged(bad), /"session/, JSON.stringify(bad));
  }
});

test("a config without the required fields is rejected", () => {
  const file = join(mkdtempSync(join(tmpdir(), "milestoner-")), "config.json");
  writeFileSync(file, JSON.stringify({ run: "no-agent" }));
  assert.throws(() => loadConfig(file, "/p"), /missing required field "agent"/);
});

test("verify defaults: no command, the tag required, a half-hour timeout", () => {
  const config = mergeConfig({ run: "v", agent: { command: "claude" }, infra: {} } as never, "config.json", "/p");
  assert.deepEqual(config.verify, { command: null, milestones: {}, requireTag: true, timeoutSeconds: 1800 });
});

test("a partial verify block keeps the defaults it does not mention", () => {
  const config = mergeConfig(
    { run: "v", agent: { command: "claude" }, infra: {}, verify: { command: "npm test" } } as never,
    "config.json",
    "/p",
  );
  assert.equal(config.verify.command, "npm test");
  assert.equal(config.verify.requireTag, true);
  assert.equal(config.verify.timeoutSeconds, 1800);
});

test("resolveVerifyCommand: the milestone's own entry wins, null skips, placeholders are filled", () => {
  const config = defaultConfig("checkout", "/p");
  config.verify.command = "npm test -- --run {{run}}";
  config.verify.milestones = { M02: "npm run e2e -- {{milestoneId}}", M03: null };

  assert.equal(resolveVerifyCommand(config, "M01"), "npm test -- --run checkout");
  assert.equal(resolveVerifyCommand(config, "M02"), "npm run e2e -- M02");
  assert.equal(resolveVerifyCommand(config, "M03"), null);

  config.verify.command = null;
  assert.equal(resolveVerifyCommand(config, "M01"), null);
});

test("a verify block that could not run is refused at load, not at the first done", () => {
  const base = { run: "v", agent: { command: "claude" }, infra: {} };
  const refuse = (verify: unknown, pattern: RegExp) =>
    assert.throws(() => mergeConfig({ ...base, verify } as never, "config.json", "/p"), pattern);

  refuse("npm test", /"verify" must be an object/);
  refuse({ command: 42 }, /"verify.command" must be a command line or null/);
  refuse({ command: "  " }, /"verify.command" must be a command line or null/);
  refuse({ milestones: ["npm test"] }, /"verify.milestones" must be an object/);
  refuse({ milestones: { M01: 3 } }, /"verify.milestones.M01" must be a command line or null/);
  refuse({ requireTag: "yes" }, /"verify.requireTag" must be true or false/);
  refuse({ timeoutSeconds: 0 }, /"verify.timeoutSeconds" must be a positive number/);
});

test("budget defaults to no cap, and one that could never bind is refused at load", () => {
  const base = { run: "b", agent: { command: "claude" }, infra: {} };
  const merge = (budget?: unknown) => mergeConfig({ ...base, budget } as never, "config.json", "/p").budget;
  assert.deepEqual(merge(), { sessionUsd: null, runUsd: null });
  assert.deepEqual(merge({ runUsd: 50 }), { sessionUsd: null, runUsd: 50 });
  assert.throws(() => merge(40), /"budget" must be an object/);
  for (const bad of [0, -1, "40"]) assert.throws(() => merge({ sessionUsd: bad }), /"budget.sessionUsd" must be a positive number/);
});
