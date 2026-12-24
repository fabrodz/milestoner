import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appendMilestone } from "./add.js";
import { defaultConfig } from "./config.js";
import { MILESTONER_DIR, layoutFor } from "./paths.js";
import { run } from "./runner.js";
import type { RunState } from "./types.js";

// The runner registers itself in the machine registry; keep these runs out of the real one.
process.env.MILESTONER_HOME = mkdtempSync(join(tmpdir(), "milestoner-home-"));

const PRELUDE = `
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [id, dir] = process.argv.slice(2);
const claim = () => writeFileSync(dir + "/result.json", JSON.stringify({ milestone: id, status: "done", evidence: ["AC1: ok"] }));
console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(2000) }] } }));
`;

function scaffold(agent: string, ids = ["M01"]) {
  const root = mkdtempSync(join(tmpdir(), "milestoner-overnight-"));
  const layout = layoutFor(root);
  mkdirSync(layout.prompts, { recursive: true });
  writeFileSync(join(root, "agent.mjs"), PRELUDE + agent);
  const state: RunState = {
    run: "night",
    createdAt: new Date(0).toISOString(),
    runComplete: false,
    rev: 0,
    milestones: ids.map((id) => ({ id, title: id, prompt: `${id}.md`, status: "pending", attempts: 0, evidence: [], history: [] })),
  };
  writeFileSync(layout.state, JSON.stringify(state));
  const config = defaultConfig("night", root);
  config.agent = { command: process.execPath, args: [join(root, "agent.mjs"), "{{milestoneId}}", join(root, MILESTONER_DIR)], modelArgs: [], model: null, env: {} };
  config.retryDelaySeconds = 0;
  config.infra.genericWaitSeconds = 0;
  return { root, layout, config };
}

type Scene = ReturnType<typeof scaffold>;
const start = (s: Scene, once = true) => run({ config: s.config, layout: s.layout, once, noLint: true, signal: new AbortController().signal });
const stateOf = (s: Scene) => JSON.parse(readFileSync(s.layout.state, "utf8")) as RunState;
const logOf = (s: Scene) => readFileSync(s.layout.runLog, "utf8");

test("an overloaded API refunds the attempt, and the milestone closes when it comes back", async () => {
  const s = scaffold(`
const seen = dir + "/tries";
const n = existsSync(seen) ? Number(readFileSync(seen, "utf8")) : 0;
writeFileSync(seen, String(n + 1));
if (n < 4) console.log(JSON.stringify({ type: "result", is_error: true, api_error_status: 529, result: "API Error: 529 Overloaded" }));
else claim();
`);
  assert.equal(await start(s, false), "complete");
  const m = stateOf(s).milestones[0]!;
  assert.equal(m.attempts, 0, "four failures would have blocked a three-attempt milestone");
  assert.equal(m.history.filter((h) => h.outcome === "infra-failure").length, 4);
  assert.match(logOf(s), /infra:api-error .*529 Overloaded/);
});

test("a session that goes quiet is ended, charged, and the reason recorded for the next one", async () => {
  const s = scaffold(`setInterval(() => {}, 1000);`);
  s.config.session.idleMinutes = 1 / 60;
  await start(s);
  const m = stateOf(s).milestones[0]!;
  assert.equal(m.attempts, 1);
  assert.match(m.history[0]?.detail ?? "", /no output and no liveness signal/);
  assert.match(logOf(s), /\| session-stopped \|/);
});

test("a silent session is left alone while a watched path keeps changing", async () => {
  const s = scaffold(`
let n = 0;
const t = setInterval(() => { writeFileSync("work.txt", String(n)); if (++n === 12) { clearInterval(t); claim(); } }, 250);
`);
  s.config.liveness = ["work.txt"];
  s.config.session.idleMinutes = 1.5 / 60;
  await start(s);
  assert.equal(stateOf(s).milestones[0]?.status, "done");
});

test("maxMinutes ends a session however busy it is", async () => {
  const s = scaffold(`setInterval(() => console.log("still going"), 100);`);
  s.config.session = { idleMinutes: null, maxMinutes: 1 / 60 };
  await start(s);
  assert.match(stateOf(s).milestones[0]?.history[0]?.detail ?? "", /session limit/);
});

test("a process the agent leaves behind does not hold the run", async () => {
  const s = scaffold(`
claim();
spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: ["ignore", "inherit", "inherit"], detached: true }).unref();
`);
  const t0 = Date.now();
  await start(s);
  assert.ok(Date.now() - t0 < 20_000, "the run waited for the leftover process");
  assert.equal(stateOf(s).milestones[0]?.status, "done");
  assert.match(logOf(s), /\| leftover-process \|/);
});

test("a done typed into state.json is undone, and the milestones it skipped still run", async () => {
  const s = scaffold(`
const file = dir + "/state.json";
writeFileSync(dir + "/ran-" + id, "");
if (id === "M01") {
  const state = JSON.parse(readFileSync(file, "utf8"));
  for (const m of state.milestones) Object.assign(m, { status: "done", evidence: ["trust me"] });
  state.runComplete = true;
  writeFileSync(file, JSON.stringify(state));
}
claim();
`, ["M01", "M02", "M03"]);
  assert.equal(await start(s, false), "complete");
  assert.ok(existsSync(join(s.layout.dir, "ran-M02")) && existsSync(join(s.layout.dir, "ran-M03")));
  assert.deepEqual(stateOf(s).milestones.map((m) => m.evidence), [["AC1: ok"], ["AC1: ok"], ["AC1: ok"]]);
  assert.match(logOf(s), /\| state-restored \| M01 was edited, M02 was edited, M03 was edited, the run was marked complete/);
});

test("a state.json the session broke is put back rather than ending the run", async () => {
  const s = scaffold(`writeFileSync(dir + "/state.json", "{ nope"); claim();`);
  await start(s);
  assert.equal(stateOf(s).milestones[0]?.status, "done");
});

test("a milestone the user adds and one they unblock mid-session both survive", async () => {
  const s = scaffold(`
const file = dir + "/state.json";
const state = JSON.parse(readFileSync(file, "utf8"));
Object.assign(state.milestones[1], { status: "pending", attempts: 0 });
writeFileSync(file, JSON.stringify(state));
setTimeout(claim, 1500);
`, ["M01", "M02"]);
  const seeded = stateOf(s);
  Object.assign(seeded.milestones[1]!, { status: "blocked", attempts: 3 });
  writeFileSync(s.layout.state, JSON.stringify(seeded));

  const running = start(s);
  await new Promise((r) => setTimeout(r, 900));
  appendMilestone(s.layout, "added by hand");
  await running;

  assert.deepEqual(stateOf(s).milestones.map((m) => [m.id, m.status]), [["M01", "done"], ["M02", "pending"], ["M03", "pending"]]);
  assert.doesNotMatch(logOf(s), /state-restored/);
});
