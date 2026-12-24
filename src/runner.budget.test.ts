import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultConfig } from "./config.js";
import { MILESTONER_DIR, layoutFor } from "./paths.js";
import { run } from "./runner.js";
import type { BudgetConfig, RunState } from "./types.js";

process.env.MILESTONER_HOME = mkdtempSync(join(tmpdir(), "milestoner-home-"));

// Spends COST, and like the real CLI stops itself without a result when that passes its --cap.
const AGENT = `
import { appendFileSync, writeFileSync } from "node:fs";
const [id, dir, cost, finishes, , cap] = process.argv.slice(2);
appendFileSync(dir + "/launches.txt", id + " " + (cap ?? "none") + "\\n");
const over = cap !== undefined && Number(cost) >= Number(cap);
if (!over || finishes === "yes") writeFileSync(dir + "/result.json", JSON.stringify({ milestone: id, status: "done", evidence: ["AC1: ok"] }));
console.log(JSON.stringify({ type: "result", subtype: over ? "error_max_budget_usd" : "success", total_cost_usd: Number(cost) }));
process.exit(over ? 1 : 0);
`;

function scaffold(budget: Partial<BudgetConfig>, cost: number, finishes = false) {
  const root = mkdtempSync(join(tmpdir(), "milestoner-budget-"));
  const layout = layoutFor(root);
  mkdirSync(layout.prompts, { recursive: true });
  writeFileSync(join(root, "agent.mjs"), AGENT);
  const ids = ["M01", "M02", "M03"];
  for (const id of ids) {
    writeFileSync(
      join(layout.prompts, `${id}.md`),
      `# ${id}\n\n## Objective\n\nA fixture.\n\n## Acceptance criteria\n\n- **AC1** - it holds (evidence: result.json)\n\n## Exit\n\n- Tagged budget-test-${id}.\n`,
    );
  }
  const state: RunState = {
    run: "budget-test",
    createdAt: new Date(0).toISOString(),
    runComplete: false,
    rev: 0,
    milestones: ids.map((id) => ({ id, title: id, prompt: `${id}.md`, status: "pending", attempts: 0, evidence: [], history: [] })),
  };
  writeFileSync(layout.state, JSON.stringify(state));
  const config = defaultConfig("budget-test", root);
  config.agent = {
    command: process.execPath,
    args: [join(root, "agent.mjs"), "{{milestoneId}}", join(root, MILESTONER_DIR), String(cost), finishes ? "yes" : "no"],
    modelArgs: [],
    budgetArgs: ["--cap", "{{budget}}"],
    model: null,
    env: {},
  };
  config.budget = { ...config.budget, ...budget };
  config.retryDelaySeconds = 0;
  const launches = () => {
    const file = join(layout.dir, "launches.txt");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  };
  return {
    config,
    layout,
    launches,
    go: () => run({ config, layout, signal: new AbortController().signal }),
    state: () => JSON.parse(readFileSync(layout.state, "utf8")) as RunState,
  };
}

test("no budget: no cap is passed, and the cost is still recorded", async () => {
  const s = scaffold({}, 2);
  assert.equal(await s.go(), "complete");
  assert.deepEqual(s.launches(), ["M01 none", "M02 none", "M03 none"]);
  assert.equal(s.state().milestones[0]?.history[0]?.costUsd, 2);
});

test("a session cut at its own cap blocks at once instead of spending it again", async () => {
  const s = scaffold({ sessionUsd: 5 }, 6);
  assert.equal(await s.go(), "blocked");
  assert.equal(s.launches().length, 1, "one session, however many attempts were left");
  const m = s.state().milestones[0]!;
  assert.equal(m.status, "blocked");
  assert.equal(m.history[0]?.outcome, "blocked", "never refunded as an infrastructure death");
  assert.match(m.diagnosis?.symptom ?? "", /spend cap at \$6\.00/);
  assert.match(m.diagnosis?.userAction ?? "", /budget\.sessionUsd/);
});

test("a result written before the cap is graded on its merits", async () => {
  const s = scaffold({ sessionUsd: 5 }, 6, true);
  assert.equal(await s.go(), "complete");
});

test("the run cap gives a session only what is left, and running out charges no attempt", async () => {
  const s = scaffold({ sessionUsd: 9, runUsd: 10 }, 6);
  assert.equal(await s.go(), "budget-exhausted");
  assert.deepEqual(s.launches(), ["M01 9.0000", "M02 4.0000"]);
  const m = s.state().milestones[1]!;
  assert.equal(m.status, "pending");
  assert.equal(m.attempts, 0);
  assert.equal(m.history.length, 1);
});

test("a spent run launches nothing on relaunch until the cap is raised", async () => {
  const s = scaffold({ runUsd: 10 }, 6);
  await s.go();
  const before = s.launches().length;
  assert.equal(await s.go(), "budget-exhausted");
  assert.equal(s.launches().length, before);
  s.config.budget.runUsd = 100;
  assert.equal(await s.go(), "complete");
});
