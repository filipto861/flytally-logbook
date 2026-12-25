// Short tracks from the repository's own unit tests, with the number of touch-and-goes really flown.
//
// The points are read from the test files when the harness runs. The "real-derived" ones are shapes
// the tests took from real logs, already moved to a neutral position and time there.
import { registerHooks } from "node:module";
import "./hooks.mjs";

// Loads a test file without running its tests and exports the named fixtures.
const MARK = "?gps-accuracy-fixtures=";
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "node:test" && context.parentURL?.includes(MARK))
      return { url: "data:text/javascript,export%20default%20()%20%3D%3E%20%7B%7D", shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    const loaded = next(url, context);
    const names = url.split(MARK)[1];
    return names ? { ...loaded, source: `${loaded.source}\nexport { ${names} };\n` } : loaded;
  },
});
const fixtures = (file, names) => import(`../../tests/${file}${MARK}${names.join(",")}`);

const reliability = await fixtures("v351-gps-tg-reliability.test.ts", [
  "case1LevelShiftFalsePositive",
  "case2ClimbOutFalsePositive",
  "case3DuplicateFixFalseSpeedEvent",
  "fiveTouchAndGoPositiveControl",
  "genuineFlatAltitudeStopAndGo",
  "knownMissedWindowShape",
]);
const processing = await fixtures("track-processing.test.ts", ["circuitTrack", "irregularRollingTouchAndGo"]);

// Same altitudes as in tests/v1381-gps-detection.test.ts, where they sit inside a test body.
const altitudeDiscontinuity = [
  580, 590, 600, 610, 620, 630, 635, 638, 640, 642, 515, 505, 500, 499, 540, 560, 580, 600, 615, 625, 635, 640, 645,
  650, 655, 660, 665, 670, 675, 680, 685,
].map((alt, i) => ({
  lat: 50 + i * 0.0008,
  lon: 14,
  alt,
  time: new Date(Date.parse("2026-08-29T15:59:20Z") + i * 2500).toISOString(),
}));

// name, points, touch-and-goes flown, origin
const TRACKS = [
  ["level shift", reliability.case1LevelShiftFalsePositive, 0, "real-derived"],
  ["climb-out sawtooth", reliability.case2ClimbOutFalsePositive, 0, "real-derived"],
  ["duplicate fixes", reliability.case3DuplicateFixFalseSpeedEvent, 0, "real-derived"],
  ["altitude discontinuity", altitudeDiscontinuity, 0, "test shape"],
  ["irregular rolling T&G, sparse", processing.irregularRollingTouchAndGo(false, false), 1, "test shape"],
  ["irregular rolling T&G, dense", processing.irregularRollingTouchAndGo(true, false), 1, "test shape"],
  ["corruption inside evidence", processing.irregularRollingTouchAndGo(false, true), 0, "test shape, must fail closed"],
  ["five rolling T&G", reliability.fiveTouchAndGoPositiveControl(), 5, "synthetic"],
  ["flat-altitude stop-and-go", reliability.genuineFlatAltitudeStopAndGo(), 1, "synthetic"],
  ["circuit", processing.circuitTrack(), 1, "synthetic"],
  ["fast low pass, 170 km/h", processing.circuitTrack(170), 0, "synthetic"],
  // The unit test asserts that today's detector misses this one; it was a real touch-and-go shape.
  ["known missed +11 points", reliability.knownMissedWindowShape, 1, "test shape, known miss"],
];

export function measureRepositoryTracks(detect) {
  return Object.fromEntries(
    TRACKS.map(([name, points, want, origin]) => {
      const got = detect(points, { fixture: true }).parts.reduce((sum, part) => sum + part.tng.length, 0);
      return [name, { want, got, origin }];
    }),
  );
}
