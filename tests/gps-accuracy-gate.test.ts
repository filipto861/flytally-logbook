import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const gate = fileURLToPath(new URL("../tooling/gps-accuracy/gate.mjs", import.meta.url));
const baseline = fileURLToPath(new URL("../tooling/gps-accuracy/baseline.summary.json", import.meta.url));

// Runs the gate with the committed baseline against a modified copy of it.
function gateAfter(change: (summary: any) => void) {
  const directory = mkdtempSync(join(tmpdir(), "gps-accuracy-gate-"));
  try {
    const summary = JSON.parse(readFileSync(baseline, "utf8"));
    change(summary);
    const file = join(directory, "after.summary.json");
    writeFileSync(file, JSON.stringify(summary));
    return spawnSync(process.execPath, [gate, baseline, file], { encoding: "utf8" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("GPS accuracy gate passes an unchanged or slightly different measurement", () => {
  assert.equal(gateAfter(() => {}).status, 0);
  assert.equal(gateAfter((s) => { s.aeroplaneBySampling.s5.recall -= 0.01; }).status, 0);
  assert.equal(gateAfter((s) => { s.aeroplaneBySampling.s1.recall = 0.9; }).status, 0);
});

test("GPS accuracy gate fails on worse recall, worse times and a newly wrong repository track", () => {
  const recall = gateAfter((s) => { s.aeroplaneBySampling.s5.recall -= 0.1; });
  assert.equal(recall.status, 1);
  assert.match(recall.stdout, /WORSE {2}aeroplaneBySampling s5 recall/);
  assert.equal(gateAfter((s) => { s.allBySampling.s10.toAbs95 += 30; }).status, 1);
  assert.equal(gateAfter((s) => { s.repositoryTracks.circuit.got = 0; }).status, 1);
});

test("GPS accuracy gate cannot be passed by missing data, detector errors or another configuration", () => {
  assert.equal(gateAfter((s) => { delete s.aeroplaneBySampling.s1; }).status, 1);
  assert.equal(gateAfter((s) => { s.allBySampling.s1.recall = null; }).status, 1);
  assert.equal(gateAfter((s) => { s.allBySampling.s1.detectorErrors = 1; }).status, 1);
  assert.equal(gateAfter((s) => { s.config.seeds = 3; }).status, 2);
});
