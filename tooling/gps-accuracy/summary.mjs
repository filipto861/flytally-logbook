// Aggregates the scored runs into the summary JSON (read by gate.mjs) and the human-readable tables.

// The rest are complete logs of powered aeroplanes flown between airfields, the core use case.
const NOT_COMPLETE_AEROPLANE = new Set([
  "glider_winch_short",
  "glider_winch_soaring",
  "glider_aerotow_soaring",
  "glider_landout",
  "heli_1_offairport",
  "heli_3_offairport",
  "balloon_free",
  "phone_log_then_car",
  "truncated_start",
  "truncated_end",
  "airborne_start_tg2",
  "airborne_end_tg2",
]);

const quantile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
};
const round = (value) => (Number.isFinite(value) ? Math.round(value * 1e4) / 1e4 : null);

function aggregate(group) {
  const rows = group.filter((r) => r.quality);
  const total = (key) => rows.reduce((sum, r) => sum + (r[key] || 0), 0);
  const known = (key) => rows.map((r) => r[key]).filter((v) => v !== null && v !== undefined);
  const absolute = (key) => known(key).map(Math.abs);
  const share = (list, test) => list.filter(test).length / list.length;
  const tp = total("tgTP");
  const fp = total("tgFP");
  const fn = total("tgFN");
  const dep = rows.filter((r) => r.depTruth);
  const arr = rows.filter((r) => r.arrTruth);
  const night = rows.filter((r) => r.nightTruth !== null);
  const nightErrors = night.filter((r) => r.night !== null).map((r) => Math.abs(r.night - r.nightTruth));
  const result = {
    runs: rows.length,
    noPoints: group.filter((r) => r.noPoints).length,
    detectorErrors: group.filter((r) => r.error).length,
    tp,
    fp,
    fn,
    precision: tp + fp ? tp / (tp + fp) : null,
    recall: tp + fn ? tp / (tp + fn) : null,
    shown: tp + fn ? total("tgShown") / (tp + fn) : null, // recall including landings the pilot is asked about
    asked: total("tgAsked"),
    landExact: share(rows, (r) => r.land === r.landTruth),
    landOver: share(rows, (r) => r.land > r.landTruth),
    landUnder: share(rows, (r) => r.land < r.landTruth),
    flightsOk: share(rows, (r) => r.flights === r.flightsTruth),
    toMed: quantile(known("takeoffErr"), 0.5),
    toAbs50: quantile(absolute("takeoffErr"), 0.5),
    toAbs95: quantile(absolute("takeoffErr"), 0.95),
    laMed: quantile(known("landingErr"), 0.5),
    laAbs50: quantile(absolute("landingErr"), 0.5),
    laAbs95: quantile(absolute("landingErr"), 0.95),
    air50: quantile(absolute("airErrMin"), 0.5),
    air95: quantile(absolute("airErrMin"), 0.95),
    blk50: quantile(absolute("blockErrMin"), 0.5),
    blk95: quantile(absolute("blockErrMin"), 0.95),
    depOk: share(dep, (r) => r.dep === r.depTruth),
    depWrong: share(dep, (r) => r.dep && r.dep !== r.depTruth),
    arrOk: share(arr, (r) => r.arr === r.arrTruth),
    arrWrong: share(arr, (r) => r.arr && r.arr !== r.arrTruth),
    dateOk: share(rows.filter((r) => r.dateOk !== null), (r) => r.dateOk),
    fabTo: total("fabTakeoff"),
    fabLa: total("fabLanding"),
    unkTo: share(rows, (r) => r.unkTakeoff),
    unkLa: share(rows, (r) => r.unkLanding),
    nightAvail: nightErrors.length,
    nightN: night.length,
    nightErr50: quantile(nightErrors, 0.5),
    nightErr95: quantile(nightErrors, 0.95),
    dayNightAvail: share(rows, (r) => r.dayNight),
    notImportable: rows.filter((r) => !r.importable).length,
  };
  return Object.fromEntries(Object.entries(result).map(([key, value]) => [key, round(value)]));
}

const groupBy = (rows, key) => {
  const groups = {};
  for (const row of rows) (groups[row[key]] ??= []).push(row);
  return groups;
};
const mapValues = (object, fn) => Object.fromEntries(Object.entries(object).map(([k, v]) => [k, fn(v)]));

// ---------- text tables ----------
const fixed = (x, digits = 0) => (x === null ? "-" : x.toFixed(digits));
const percent = (x) => (x === null ? "-" : `${Math.round(100 * x)}%`);
const COLUMNS = [
  ["runs", (a) => a.runs + (a.noPoints ? ` (+${a.noPoints} none)` : "") + (a.detectorErrors ? ` (+${a.detectorErrors} ERR)` : "")],
  ["T&G P", (a) => fixed(a.precision, 2)],
  ["T&G R", (a) => fixed(a.recall, 2)],
  ["shown", (a) => fixed(a.shown, 2)],
  ["asked", (a) => a.asked],
  ["invented T/O,LDG", (a) => `${a.fabTo}, ${a.fabLa}`],
  ["TP/FP/FN", (a) => `${a.tp}/${a.fp}/${a.fn}`],
  ["landings exact/over/under", (a) => `${percent(a.landExact)}/${percent(a.landOver)}/${percent(a.landUnder)}`],
  ["flights ok", (a) => percent(a.flightsOk)],
  ["T/O,LDG unknown", (a) => `${percent(a.unkTo)}, ${percent(a.unkLa)}`],
  ["T/O err s", (a) => `${fixed(a.toMed)}, ${fixed(a.toAbs95)}`],
  ["LDG err s", (a) => `${fixed(a.laMed)}, ${fixed(a.laAbs95)}`],
  ["air err min", (a) => `${fixed(a.air50, 1)}, ${fixed(a.air95, 1)}`],
  ["block err min", (a) => `${fixed(a.blk50, 1)}, ${fixed(a.blk95, 1)}`],
  ["dep ok/wrong", (a) => `${percent(a.depOk)}/${percent(a.depWrong)}`],
  ["arr ok/wrong", (a) => `${percent(a.arrOk)}/${percent(a.arrWrong)}`],
];

function table(title, header, body) {
  const width = header.map((h, i) => Math.max(h.length, ...body.map((row) => String(row[i]).length)));
  const line = (row) => row.map((cell, i) => String(cell).padEnd(width[i])).join("  ").trimEnd();
  return [`## ${title}`, "", ...[header, ...body].map(line)].join("\n");
}
const metricTable = (title, groups) =>
  table(title, ["", ...COLUMNS.map(([name]) => name)], Object.entries(groups).map(([k, a]) => [k, ...COLUMNS.map(([, f]) => f(a))]));

export function summarise(rows, repositoryTracks, config) {
  const aeroplane = rows.filter((r) => !NOT_COMPLETE_AEROPLANE.has(r.scenario));
  const cells = mapValues(groupBy(rows, "scenario"), (group) => mapValues(groupBy(group, "sampling"), aggregate));
  const data = {
    config,
    aeroplaneBySampling: mapValues(groupBy(aeroplane, "sampling"), aggregate),
    allBySampling: mapValues(groupBy(rows, "sampling"), aggregate),
    byScenario: mapValues(groupBy(rows, "scenario"), aggregate),
    repositoryTracks,
  };

  const samplings = [...new Set(rows.map((r) => r.sampling))];
  const matrix = (title, cell) =>
    table(title, ["", ...samplings], Object.entries(cells).map(([name, m]) => [name, ...samplings.map((s) => cell(m[s]))]));
  const text = [
    `GPS detector accuracy on simulated flights: ${rows.length} runs, ${JSON.stringify(config)}`,
    `T&G = intermediate landings (touch-and-go, stop-and-go, taxi-back); P precision, R recall.
shown = recall including possible landings the pilot is asked about, asked = number of such questions.
Errors: "median signed, 95th percentile absolute" for take-off and landing times,
"median absolute, 95th percentile absolute" for air and block time.
"none" = the sampling left fewer than two points. Not a real-world accuracy figure, see README.md.`,
    metricTable("Complete aeroplane logs, per sampling", data.aeroplaneBySampling),
    metricTable("All scenarios, per sampling", data.allBySampling),
    metricTable("Per scenario, all samplings", data.byScenario),
    matrix("Intermediate landings TP/FP/FN, per scenario and sampling", (a) => `${a.tp}/${a.fp}/${a.fn}`),
    matrix("Take-off time error, s", (a) => `${fixed(a.toMed)}, ${fixed(a.toAbs95)}`),
    matrix("Landing time error, s", (a) => `${fixed(a.laMed)}, ${fixed(a.laAbs95)}`),
    table(
      "Repository test tracks, touch-and-goes",
      ["", "flown", "detected", "", "origin"],
      Object.entries(repositoryTracks).map(([name, t]) => [name, t.want, t.got, t.want === t.got ? "ok" : "DIFF", t.origin]),
    ),
  ].join("\n\n");

  // One line per group keeps the committed baseline small and its diffs readable.
  const json = Object.entries(data).map(([key, value]) => {
    if (key === "config") return `${JSON.stringify(key)}: ${JSON.stringify(value)}`;
    const lines = Object.entries(value).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
    return `${JSON.stringify(key)}: {\n${lines.join(",\n")}\n}`;
  });
  return { data: `{\n${json.join(",\n")}\n}\n`, text: `${text}\n` };
}
