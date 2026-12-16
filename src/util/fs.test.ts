import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./fs.js";

const scratch = () => mkdtempSync(join(tmpdir(), "milestoner-fs-"));

test("an atomic write lands while another process keeps reading the file", async () => {
  const dir = scratch();
  const file = join(dir, "pulse.json");
  writeJsonAtomic(file, { i: -1 });

  const loop = `const fs = require("node:fs"); process.stdout.write("up"); for (;;) { try { fs.readFileSync(process.argv[1]); } catch {} }`;
  const reader = spawn(process.execPath, ["-e", loop, file], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    await once(reader.stdout, "data");
    for (let i = 0; i < 200; i++) writeJsonAtomic(file, { i });
  } finally {
    const gone = once(reader, "exit");
    reader.kill("SIGKILL");
    await gone;
  }
  assert.deepEqual(readJson(file), { i: 199 });
  assert.deepEqual(readdirSync(dir), ["pulse.json"]);
});

test("a write that can never land still fails, and takes its temp file with it", () => {
  const dir = scratch();
  const file = join(dir, "state.json");
  mkdirSync(join(file, "occupied"), { recursive: true });

  assert.throws(() => writeJsonAtomic(file, {}));
  assert.ok(existsSync(join(file, "occupied")));
  assert.deepEqual(readdirSync(dir), ["state.json"]);
});
