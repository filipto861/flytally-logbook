#!/usr/bin/env node
// Measures a GPS detector on the simulated flights and the repository's test tracks. See README.md.
import { INVOCATION_CWD } from "./hooks.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { around, assertRankingMatchesProduction } from "./airports.mjs";
import { measureRepositoryTracks } from "./repository-tracks.mjs";
import { DEFAULT_NOISE, SAMPLINGS, sample } from "./sampling.mjs";
import { SCENARIOS } from "./scenarios.mjs";
import { nightMinutes, score } from "./score.mjs";
import { TYPES, rng } from "./sim.mjs";
import { summarise } from "./summary.mjs";

const { values: options } = parseArgs({
  options: {
    seeds: { type: "string", default: "12" }, // seeds 1..n; the committed baseline uses 12
    detector: { type: "string", default: "production" }, // name in detectors/ or path to an adapter
    out: { type: "string" }, // output path without extension
    only: { type: "string", default: "" }, // scenarios whose name contains this text
    perturb: { type: "boolean", default: false }, // held-out airframes, see README.md
    "noise-position": { type: "string", default: String(DEFAULT_NOISE.position) },
    "noise-altitude": { type: "string", default: String(DEFAULT_NOISE.altitude) },
    quiet: { type: "boolean", default: false },
  },
});
const seeds = Number(options.seeds);
const noise = { position: Number(options["noise-position"]), altitude: Number(options["noise-altitude"]) };
if (!Number.isInteger(seeds) || seeds < 1) throw new Error("--seeds must be a positive integer");
if (!(noise.position >= 0 && noise.altitude >= 0)) throw new Error("--noise-* must be numbers");
const scenarios = Object.entries(SCENARIOS).filter(([name]) => name.includes(options.only));
if (!scenarios.length) throw new Error(`No scenario matches --only=${options.only}`);

const isPath = /[/\\]/.test(options.detector);
const detectorFile = isPath
  ? resolve(INVOCATION_CWD, options.detector)
  : join(import.meta.dirname, "detectors", `${options.detector}.mjs`);
const { detect } = await import(pathToFileURL(detectorFile).href);
const out = options.out ? resolve(INVOCATION_CWD, options.out) : join(import.meta.dirname, "results", "current");

// --perturb: other airframe speeds, climb rates and circuit heights (about +-15 to 25 %), so that a
// detector tuned on the default flights can be checked on flights it has not seen.
const ORIGINAL_TYPES = structuredClone(TYPES);
function perturbAirframes(seed) {
  const r = rng(seed * 7 + 3);
  for (const key in TYPES) {
    const type = TYPES[key];
    const original = ORIGINAL_TYPES[key];
    const speed = r.u(0.85, 1.15);
    for (const p of ["vr", "vc", "cruise", "down", "fin", "td"]) type[p] = original[p] * speed;
    type.vs = original.vs * r.u(0.75, 1.25);
    type.pat = original.pat * r.u(0.75, 1.2);
    type.acc = original.acc * r.u(0.8, 1.2);
  }
}

const started = Date.now();
const rows = [];
for (const [scenario, generate] of scenarios) {
  for (let seed = 1; seed <= seeds; seed++) {
    if (options.perturb) perturbAirframes(seed);
    const flight = generate(rng((options.perturb ? 1e6 : 0) + seed * 104729 + 17));
    flight.name = scenario;
    if (seed === 1) assertRankingMatchesProduction([flight.latlon(-150, -160)]);
    const night = /twilight|night/.test(scenario) ? nightMinutes(flight) : null;
    for (const sampling of Object.keys(SAMPLINGS)) {
      const points = sample(flight, sampling, seed, noise);
      const row = { scenario, sampling, seed, points: points.length };
      if (points.length < 2) {
        rows.push({ ...row, noPoints: true });
        continue;
      }
      try {
        rows.push({ ...row, ...score(flight, sampling, detect(points, { around }), night) });
      } catch (error) {
        rows.push({ ...row, error: String(error?.stack ?? error) });
      }
    }
  }
}

const config = { scenarios: scenarios.length, seeds, perturb: options.perturb, noise };
const { data, text } = summarise(rows, measureRepositoryTracks(detect), config);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(`${out}.rows.json`, JSON.stringify(rows));
writeFileSync(`${out}.summary.json`, data);
writeFileSync(`${out}.summary.txt`, text);
if (!options.quiet) console.log(text);

const failed = rows.filter((row) => row.error);
if (failed.length) console.error(`The detector threw in ${failed.length} runs, first one:\n${failed[0].error}`);
console.log(`${rows.length} runs in ${((Date.now() - started) / 1000).toFixed(1)} s -> ${out}.{rows.json,summary.json,summary.txt}`);
