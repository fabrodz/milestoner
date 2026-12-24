import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { budgetArgsOf, readSessionCost, sessionCap } from "./cost.js";
import type { AgentConfig } from "./types.js";

function transcript(...lines: unknown[]): string {
  const file = join(mkdtempSync(join(tmpdir(), "milestoner-cost-")), "t.log");
  writeFileSync(file, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n"));
  return file;
}

test("a session that closed several times costs its last running total, not the sum", () => {
  const file = transcript({ type: "result", total_cost_usd: 63.12 }, { type: "assistant" }, { type: "result", total_cost_usd: 63.65 });
  assert.deepEqual(readSessionCost(file), { usd: 63.65, hitCap: false });
});

test("the cap is read from the closing event, never from text that quotes it", () => {
  assert.equal(readSessionCost(transcript({ type: "result", subtype: "error_max_budget_usd", total_cost_usd: 1 })).hitCap, true);
  const quoted = { type: "user", message: { content: '{"type":"result","subtype":"error_max_budget_usd"}' } };
  assert.deepEqual(readSessionCost(transcript(quoted)), { usd: null, hitCap: false });
});

test("no closing event, plain text and a missing file are unknown, not free", () => {
  for (const file of [transcript({ type: "assistant" }), transcript("all done"), join(tmpdir(), "milestoner-no-such.log")]) {
    assert.equal(readSessionCost(file).usd, null);
  }
});

test("the session cap is the lower of its own and what is left of the run", () => {
  assert.deepEqual(sessionCap({ sessionUsd: null, runUsd: null }, 5), { usd: null, fromRun: false });
  assert.deepEqual(sessionCap({ sessionUsd: 10, runUsd: 100 }, 5), { usd: 10, fromRun: false });
  assert.deepEqual(sessionCap({ sessionUsd: 10, runUsd: 12 }, 5), { usd: 7, fromRun: true });
  assert.deepEqual(sessionCap({ sessionUsd: null, runUsd: 12 }, 5), { usd: 7, fromRun: true });
});

test("only claude gets a cap flag it was not given", () => {
  const agent = (command: string, budgetArgs?: string[]): AgentConfig => ({ command, args: [], modelArgs: [], model: null, env: {}, budgetArgs });
  const flag = ["--max-budget-usd", "{{budget}}"];
  assert.deepEqual(budgetArgsOf(agent("claude")), flag);
  assert.deepEqual(budgetArgsOf(agent("C:\\Users\\x\\claude.exe")), flag);
  assert.deepEqual(budgetArgsOf(agent("codex")), []);
  assert.deepEqual(budgetArgsOf(agent("codex", ["--cap", "{{budget}}"])), ["--cap", "{{budget}}"]);
});
