#!/usr/bin/env node
// Regression gate: exits 1 when the new measurement is worse than the baseline, 2 when the two
// cannot be compared.
//
//   node tooling/gps-accuracy/gate.mjs                          # results/current against the baseline
//   node tooling/gps-accuracy/gate.mjs a.summary.json b.summary.json
//   node tooling/gps-accuracy/gate.mjs --accept                 # results/current becomes the baseline
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REAL_PATTERNS } from "./scenarios.mjs";

const BASELINE = join(import.meta.dirname, "baseline.summary.json");
const CURRENT = join(import.meta.dirname, "results", "current.summary.json");

// metric, allowed change (negative: may drop by this much, positive: may grow), may become unknown.
// "Unknown" is legitimate where a detector stops guessing; it is printed as a note.
const METRICS = [
  ["precision", -0.02, true],
  ["recall", -0.02, false],
  ["shown", -0.02, false],
  ["landExact", -0.02, false],
  ["landOver", 0.02, false],
  ["unkTo", 0.02, false],
  ["unkLa", 0.02, false],
  ["flightsOk", -0.02, false],
  ["depOk", -0.02, false],
  ["arrOk", -0.02, false],
  ["toAbs95", 5, true],
  ["laAbs95", 5, true],
  ["air95", 0.5, true],
];

// Counts that may never grow, checked for every sampling and real pattern.
const NEVER_MORE = ["fabTo", "fabLa"];

function compare(before, after) {
  const worse = [];
  const notes = [];
  for (const group of ["aeroplaneBySampling", "allBySampling", "byScenario"])
    for (const [name, a] of Object.entries(before[group])) {
      if (group === "byScenario" && !(name in REAL_PATTERNS)) continue;
      const b = after[group]?.[name];
      const where = `${group} ${name}`;
      if (!b) {
        worse.push(`${where}: missing from the new measurement`);
        continue;
      }
      if (b.detectorErrors > a.detectorErrors) worse.push(`${where}: detector threw in ${b.detectorErrors} runs`);
      for (const metric of NEVER_MORE) if (b[metric] > a[metric]) worse.push(`${where} ${metric}: ${a[metric]} -> ${b[metric]}`);
      for (const [metric, tolerance, mayBecomeUnknown] of METRICS) {
        if (a[metric] === null) continue;
        if (b[metric] === null || b[metric] === undefined) {
          (mayBecomeUnknown ? notes : worse).push(`${where} ${metric}: now unknown, was ${a[metric]}`);
          continue;
        }
        const change = b[metric] - a[metric];
        if (tolerance < 0 ? change < tolerance : change > tolerance)
          worse.push(`${where} ${metric}: ${a[metric]} -> ${b[metric]}`);
      }
    }
  for (const [name, a] of Object.entries(before.repositoryTracks)) {
    const b = after.repositoryTracks?.[name];
    if (!b) worse.push(`repository track "${name}": missing from the new measurement`);
    else if (a.got === a.want && b.got !== b.want)
      worse.push(`repository track "${name}": ${b.want} touch-and-goes flown, ${b.got} detected`);
  }
  return { worse, notes };
}

const args = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
if (args[0] === "--accept") {
  const { config } = read(CURRENT);
  if (JSON.stringify(config) !== JSON.stringify(read(BASELINE).config))
    console.log("Note: the new baseline uses another configuration than the old one.");
  for (const extension of ["json", "txt"])
    copyFileSync(CURRENT.replace(/json$/, extension), BASELINE.replace(/json$/, extension));
  console.log(`Baseline replaced, ${JSON.stringify(config)}. Explain why in the commit message.`);
} else {
  const [before, after] = [read(args[0] ?? BASELINE), read(args[1] ?? CURRENT)];
  if (JSON.stringify(before.config) !== JSON.stringify(after.config)) {
    console.error(`Not comparable: ${JSON.stringify(before.config)} against ${JSON.stringify(after.config)}`);
    process.exit(2);
  }
  const { worse, notes } = compare(before, after);
  for (const note of notes) console.log(`note   ${note}`);
  for (const line of worse) console.log(`WORSE  ${line}`);
  console.log(worse.length ? `GPS accuracy gate FAILED: ${worse.length} regressions` : "GPS accuracy gate passed: no regression beyond tolerance");
  process.exitCode = worse.length ? 1 : 0;
}
