import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defaultConfig } from "./config.js";
import { newestSignal } from "./pulse.js";

/** Files listed oldest first, a minute apart, so the last one is the newest signal if it is seen. */
function project(files: string[]) {
  const root = mkdtempSync(join(tmpdir(), "milestoner-pulse-"));
  files.forEach((file, i) => {
    const full = join(root, file);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, "x");
    const at = new Date(Date.now() - (files.length - i) * 60_000);
    utimesSync(full, at, at);
  });
  return defaultConfig("t", root);
}

test("build output inside a watched directory is not a sign of work", () => {
  for (const folder of ["node_modules", "dist", "obj", "bin"]) {
    const config = { ...project(["app/src/main.ts", `app/${folder}/out.js`]), liveness: ["app"] };
    assert.equal(newestSignal(config)?.path, join("app", "src", "main.ts"), folder);
  }
});

test("folders only one editor writes to count as source until the project says otherwise", () => {
  const config = { ...project(["app/src/main.ts", "app/Library/cache.bin"]), liveness: ["app"] };
  assert.equal(newestSignal(config)?.path, join("app", "Library", "cache.bin"));
  assert.equal(newestSignal({ ...config, livenessIgnore: ["Library"] })?.path, join("app", "src", "main.ts"));
});

test("livenessIgnore replaces the default list, so source under bin can be watched", () => {
  const config = { ...project(["app/src/main.ts", "app/bin/cli.ts"]), liveness: ["app"], livenessIgnore: ["node_modules"] };
  assert.equal(newestSignal(config)?.path, join("app", "bin", "cli.ts"));
});

test("dot-entries stay skipped with an empty list: the engine's own writes are never a signal", () => {
  const config = { ...project(["src/main.ts", ".milestoner/state.json"]), liveness: ["."], livenessIgnore: [] };
  assert.equal(newestSignal(config)?.path, join("src", "main.ts"));
});

test("a path watched by name is scanned even when its name is on the list", () => {
  const config = { ...project(["bin/cli.ts"]), liveness: ["bin"] };
  assert.equal(newestSignal(config)?.path, join("bin", "cli.ts"));
});
