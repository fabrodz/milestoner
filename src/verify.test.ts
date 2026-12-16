import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultConfig } from "./config.js";
import { confirmDone, gitTagExists, runVerifyCommand } from "./verify.js";

// Quoted for both shells the command line can land in: sh and cmd.exe. No double quote, no % inside.
const node = (script: string) => `"${process.execPath}" -e "${script}"`;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
}

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "milestoner-verify-git-"));
  git(root, "init", "-q");
  git(root, "commit", "-q", "--allow-empty", "-m", "start");
  return root;
}

test("runVerifyCommand: exit code, last line, and the whole output in the log", async () => {
  const root = mkdtempSync(join(tmpdir(), "milestoner-verify-"));
  const log = join(root, "logs", "M01.verify.log");
  const r = await runVerifyCommand({
    line: node("console.log('first'); console.error('12 passed, 2 failed'); process.exit(3)"),
    cwd: root,
    log,
    timeoutSeconds: 30,
  });

  assert.equal(r.exitCode, 3);
  assert.equal(r.timedOut, false);
  assert.equal(r.lastLine, "12 passed, 2 failed");
  const written = readFileSync(log, "utf8");
  assert.match(written, /first/);
  assert.match(written, /12 passed, 2 failed/);
});

test("runVerifyCommand: a command that outlives its timeout is ended and reported as such", async () => {
  const root = mkdtempSync(join(tmpdir(), "milestoner-verify-"));
  const started = Date.now();
  const r = await runVerifyCommand({
    line: node("setInterval(function () {}, 1000)"),
    cwd: root,
    log: join(root, "v.log"),
    timeoutSeconds: 0.5,
    killGraceMs: 200,
  });

  assert.equal(r.timedOut, true);
  assert.notEqual(r.exitCode, 0);
  assert.ok(Date.now() - started < 15_000, "the timeout has to end the command, not wait for it");
});

test("gitTagExists: null outside a repository, then false and true inside one", () => {
  assert.equal(gitTagExists(mkdtempSync(join(tmpdir(), "milestoner-verify-")), "run-M01"), null);

  const root = repo();
  assert.equal(gitTagExists(root, "run-M01"), false);
  git(root, "tag", "run-M01");
  assert.equal(gitTagExists(root, "run-M01"), true);
});

test("confirmDone: a missing tag refuses the claim before any command runs", async () => {
  const root = repo();
  const config = defaultConfig("vt", root);
  config.verify.command = node("require('fs').writeFileSync('ran.txt', 'x')");

  const check = await confirmDone(config, "M01", join(root, "M01.verify.log"));

  assert.equal(check.confirmed, false);
  assert.match(check.confirmed ? "" : check.reason, /git tag vt-M01 does not exist/);
  assert.throws(() => readFileSync(join(root, "ran.txt")), "the command must not run behind a failed tag check");
});

test("confirmDone: the tag and a passing command confirm, and both are named", async () => {
  const root = repo();
  git(root, "tag", "vt-M01");
  const config = defaultConfig("vt", root);
  config.verify.command = node("process.exit(0)");

  const check = await confirmDone(config, "M01", join(root, "M01.verify.log"));

  assert.equal(check.confirmed, true);
  assert.deepEqual(check.confirmed ? check.checks : [], ["tag vt-M01", `\`${config.verify.command}\``]);
});

test("confirmDone: a failing command refuses the claim and points at its log", async () => {
  const root = mkdtempSync(join(tmpdir(), "milestoner-verify-"));
  const config = defaultConfig("vt", root);
  config.verify.command = node("console.log('3 failed'); process.exit(1)");

  const check = await confirmDone(config, "M01", join(root, ".milestoner", "logs", "M01-x.verify.log"));

  assert.equal(check.confirmed, false);
  const reason = check.confirmed ? "" : check.reason;
  assert.match(reason, /exited 1/);
  assert.match(reason, /last line "3 failed"/);
  assert.match(reason, /log \.milestoner\/logs\/M01-x\.verify\.log/);
});

test("confirmDone: outside git with no command there is nothing to check, and that is a confirmation", async () => {
  const config = defaultConfig("vt", mkdtempSync(join(tmpdir(), "milestoner-verify-")));
  const check = await confirmDone(config, "M01", join(config.projectRoot, "v.log"));
  assert.deepEqual(check, { confirmed: true, checks: [] });
});

test("confirmDone: requireTag false skips the tag even in a repository", async () => {
  const root = repo();
  const config = defaultConfig("vt", root);
  config.verify.requireTag = false;
  const check = await confirmDone(config, "M01", join(root, "v.log"));
  assert.deepEqual(check, { confirmed: true, checks: [] });
});
