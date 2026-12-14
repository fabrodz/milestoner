import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultConfig } from "./config.js";
import { MILESTONER_DIR, layoutFor } from "./paths.js";
import { run } from "./runner.js";
import type { RunState } from "./types.js";

// The runner registers itself in the machine registry; keep these runs out of the real one.
process.env.MILESTONER_HOME = mkdtempSync(join(tmpdir(), "milestoner-home-"));

// A stand-in for the agent that claims whatever verdict the test put in verdict.json, with a
// transcript large enough never to be graded as an infrastructure death.
const AGENT = `
import { readFileSync, writeFileSync } from "node:fs";
const [id, dir, verdictFile] = process.argv.slice(2);
console.log("x".repeat(2000));
writeFileSync(dir + "/result.json", readFileSync(verdictFile, "utf8").replace("__ID__", id));
`;

const node = (script: string) => `"${process.execPath}" -e "${script}"`;

function prompt(run: string, id: string, criteria: number): string {
  const bullets = Array.from({ length: criteria }, (_, i) => `- **AC${i + 1}** - criterion ${i + 1} holds (evidence: result.json)`);
  return [`# ${id}`, "## Objective", "A fixture milestone.", "## Acceptance criteria", bullets.join("\n"), "## Exit", `- Tagged ${run}-${id}.`].join("\n\n");
}

function scaffold(verdict: unknown, criteria = 1) {
  const root = mkdtempSync(join(tmpdir(), "milestoner-verify-run-"));
  const layout = layoutFor(root);
  mkdirSync(layout.prompts, { recursive: true });
  writeFileSync(join(root, "agent.mjs"), AGENT);
  writeFileSync(join(root, "verdict.json"), JSON.stringify(verdict));
  writeFileSync(join(layout.prompts, "M01.md"), prompt("verify-test", "M01", criteria));

  const state: RunState = {
    run: "verify-test",
    createdAt: new Date(0).toISOString(),
    runComplete: false,
    rev: 0,
    milestones: [{ id: "M01", title: "M01", prompt: "M01.md", status: "pending", attempts: 0, evidence: [], history: [] }],
  };
  writeFileSync(layout.state, JSON.stringify(state));

  const config = defaultConfig("verify-test", root);
  config.agent = {
    command: process.execPath,
    args: [join(root, "agent.mjs"), "{{milestoneId}}", join(root, MILESTONER_DIR), join(root, "verdict.json")],
    modelArgs: [],
    model: null,
    env: {},
  };
  config.retryDelaySeconds = 0;
  return { root, layout, config };
}

const once = (s: ReturnType<typeof scaffold>) =>
  run({ config: s.config, layout: s.layout, once: true, signal: new AbortController().signal });

const stateOf = (s: ReturnType<typeof scaffold>) => JSON.parse(readFileSync(s.layout.state, "utf8")) as RunState;

test("a done the verify command refutes is a retry, with the reason in the attempt record and the run log", async () => {
  const s = scaffold({ milestone: "__ID__", status: "done", evidence: ["AC1: all green"] });
  s.config.verify.command = node("console.log('1 failed'); process.exit(1)");

  await once(s);

  const m = stateOf(s).milestones[0]!;
  assert.equal(m.status, "pending");
  assert.equal(m.attempts, 1, "a refuted claim is work, so it consumes the attempt");
  assert.equal(m.history[0]?.outcome, "incomplete");
  assert.match(m.history[0]?.detail ?? "", /exited 1, last line "1 failed"/);
  assert.match(readFileSync(s.layout.runLog, "utf8"), / \| M01 \| verify-failed \| /);
  assert.ok(existsSync(join(s.root, m.history[0]!.transcript.replace(/\.log$/, ".verify.log"))), "the log sits beside the transcript");
});

test("a done the verify command confirms is done, and the run log says what confirmed it", async () => {
  const s = scaffold({ milestone: "__ID__", status: "done", evidence: ["AC1: all green"] });
  s.config.verify.command = node("process.exit(0)");

  await once(s);

  assert.equal(stateOf(s).milestones[0]?.status, "done");
  assert.match(readFileSync(s.layout.runLog, "utf8"), / \| M01 \| verified \| `.+`\n/);
});

test("one evidence line for two criteria is a retry, and the verify command never runs", async () => {
  const s = scaffold({ milestone: "__ID__", status: "done", evidence: ["AC1: all green"] }, 2);
  s.config.verify.command = node("require('fs').writeFileSync('verified.txt', 'x')");

  await once(s);

  const m = stateOf(s).milestones[0]!;
  assert.equal(m.status, "pending");
  assert.match(m.history[0]?.detail ?? "", /1 evidence line for 2 acceptance criteria/);
  assert.equal(existsSync(join(s.root, "verified.txt")), false, "a claim the count already refused is not worth a test suite");
});

test("a blocked claim is never verified", async () => {
  const s = scaffold({
    milestone: "__ID__",
    status: "blocked",
    diagnosis: { symptom: "port busy", tried: ["restart"], userAction: "free the port" },
  });
  s.config.verify.command = node("require('fs').writeFileSync('verified.txt', 'x')");

  await once(s);

  assert.equal(stateOf(s).milestones[0]?.status, "blocked");
  assert.equal(existsSync(join(s.root, "verified.txt")), false);
});
