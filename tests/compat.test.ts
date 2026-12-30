import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { checkCliCompat, repairCliCompat, SHIM_SOURCE } from "../src/cli/compat";

const CLI = "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy";
const DIST = "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist";

function fakeFs(paths: string[]): (path: string) => boolean {
  const set = new Set(paths);
  return (path) => set.has(path);
}

test("checkCliCompat recognizes a lite-wb install with missing shims", () => {
  const status = checkCliCompat(CLI, fakeFs([join(DIST, "codebuddy-lite-wb.mjs")]));
  assert.equal(status.applicable, true);
  assert.equal(status.needsRepair, true);
  assert.deepEqual(status.missing, ["codebuddy.js", "codebuddy-headless.js"]);
  assert.equal(status.distDir, DIST);
  assert.match(status.summary, /缺少兼容入口/);
});

test("checkCliCompat reports complete shims and ignores full installs", () => {
  const complete = checkCliCompat(
    CLI,
    fakeFs([
      join(DIST, "codebuddy-lite-wb.mjs"),
      join(DIST, "codebuddy.js"),
      join(DIST, "codebuddy-headless.js"),
    ]),
  );
  assert.equal(complete.applicable, true);
  assert.equal(complete.needsRepair, false);
  assert.deepEqual(complete.missing, []);
  assert.equal(complete.summary, "兼容入口完整");

  const full = checkCliCompat(CLI, fakeFs([join(DIST, "codebuddy.js")]));
  assert.equal(full.applicable, false);
  assert.equal(full.needsRepair, false);

  const invalid = checkCliCompat("", fakeFs([]));
  assert.equal(invalid.applicable, false);
  assert.equal(invalid.needsRepair, false);
});

test("repairCliCompat writes only missing shims and never overwrites existing ones", () => {
  const files = new Map<string, string>();
  files.set(join(DIST, "codebuddy-lite-wb.mjs"), "bundle");
  files.set(join(DIST, "codebuddy.js"), "custom-existing");
  const deps = {
    exists: (p: string) => files.has(p),
    write: (p: string, content: string) => { files.set(p, content); },
  };

  const result = repairCliCompat(CLI, deps);
  assert.equal(result.ok, true);
  assert.deepEqual(result.written, [join(DIST, "codebuddy-headless.js")]);
  assert.equal(files.get(join(DIST, "codebuddy.js")), "custom-existing");
  assert.equal(files.get(join(DIST, "codebuddy-headless.js")), SHIM_SOURCE);

  const again = repairCliCompat(CLI, deps);
  assert.equal(again.ok, true);
  assert.deepEqual(again.written, []);
});

test("repairCliCompat writes both entries, and refuses when no lite bundle exists", () => {
  const files = new Map<string, string>([[join(DIST, "codebuddy-lite-wb.mjs"), "bundle"]]);
  const ok = repairCliCompat(CLI, {
    exists: (p) => files.has(p),
    write: (p, content) => { files.set(p, content); },
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.written, [join(DIST, "codebuddy.js"), join(DIST, "codebuddy-headless.js")]);
  assert.equal(files.get(join(DIST, "codebuddy.js")), SHIM_SOURCE);

  const refused = repairCliCompat(CLI, { exists: () => false, write: () => assert.fail("must not write") });
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.written, []);
});

test("repo shim copies and deploy script stay in sync with SHIM_SOURCE", () => {
  for (const name of ["codebuddy.js", "codebuddy-headless.js"]) {
    const copy = readFileSync(join("scripts", "cli-compat", name), "utf8");
    assert.equal(copy, SHIM_SOURCE, `scripts/cli-compat/${name} drifted from SHIM_SOURCE`);
  }
});
