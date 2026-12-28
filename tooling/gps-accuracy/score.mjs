// Compares one detector result with the simulator's truth.
import "./hooks.mjs";
import { automaticAirport } from "./airports.mjs";
import { SAMPLINGS } from "./sampling.mjs";
const { geometricSolarAltitudeDegrees } = await import("../../lib/civil-twilight.ts");

const MIN_TOLERANCE_SECONDS = 60;
const epoch = (iso) => (iso ? Date.parse(iso) / 1000 : null);
const sum = (values) => values.reduce((total, value) => total + value, 0);

/** Minutes of the flight with the sun more than 6 degrees below the horizon (production solar formula). */
export function nightMinutes(flight) {
  let seconds = 0;
  for (let t = flight.truth.liftoffs[0]; t < flight.truth.touchdowns.at(-1).t; t += 20) {
    const state = flight.at(t);
    const position = flight.latlon(state.x, state.y);
    const altitude = geometricSolarAltitudeDegrees(flight.iso(t), position.lat, position.lon);
    if (altitude !== null && altitude < -6) seconds += 20;
  }
  return seconds / 60;
}

/** Greedy one-to-one matching of detected to true landing times; returns the errors of the matches. */
function matchLandings(detected, truth, tolerance) {
  const free = [...truth];
  const errors = [];
  for (const time of detected) {
    let best = -1;
    let distance = tolerance;
    free.forEach((candidate, i) => {
      if (Math.abs(candidate - time) <= distance) {
        distance = Math.abs(candidate - time);
        best = i;
      }
    });
    if (best < 0) continue;
    errors.push(time - free[best]);
    free.splice(best, 1);
  }
  return errors;
}

export function score(flight, sampling, detected, nightTruth) {
  const { truth, t0 } = flight;
  const { parts } = detected;
  const first = parts[0];
  const last = parts.at(-1);
  const complete = !truth.noTakeoff && !truth.noLanding;

  // Intermediate landings: touch-and-go, stop-and-go, and the landing that ends an intermediate part.
  const touchdowns = truth.touchdowns.map((x) => t0 + x.t);
  const intermediate = truth.noLanding ? touchdowns.filter((t) => t <= t0 + flight.cut1) : touchdowns.slice(0, -1);
  const found = [];
  parts.forEach((part, i) => {
    found.push(...part.tng.map((x) => epoch(x.time)));
    if (i < parts.length - 1) found.push(epoch(part.landingUtc));
  });
  const tolerance = Math.max(MIN_TOLERANCE_SECONDS, (SAMPLINGS[sampling].dt || 20) * 3);
  const tgErr = matchLandings(found, intermediate, tolerance);
  // What the pilot is asked about counts neither as found nor as false, only as shown.
  const possible = parts.flatMap((part) => (part.possible ?? []).map((x) => epoch(x.time)));
  const shown = matchLandings([...found, ...possible], intermediate, tolerance).length;

  const liftoff = t0 + truth.liftoffs[0];
  const landing = touchdowns.at(-1);
  const minutesBetween = (from, to) => (from && to ? (epoch(to) - epoch(from)) / 60 : null);
  const airMinutes = first.takeoffUtc && last.landingUtc ? minutesBetween(first.takeoffUtc, last.landingUtc) : null;
  const blockMinutes = minutesBetween(first.offBlockUtc, last.onBlockUtc);

  return {
    importable: detected.importable,
    quality: detected.quality.status,
    flightsTruth: truth.flights,
    flights: parts.length,
    // The logbook total. A flight whose log ends in the air has landed too.
    landTruth: intermediate.length + 1,
    land: sum(parts.map((p) => p.landings)),
    tgTruth: intermediate.length,
    tgDet: found.length,
    tgTP: tgErr.length,
    tgFP: found.length - tgErr.length,
    tgFN: intermediate.length - tgErr.length,
    tgErr,
    tgShown: shown,
    tgAsked: possible.length,
    signals: parts.flatMap((p) => p.tng.map((x) => x.signal[0])).join(""),
    takeoffErr: truth.noTakeoff || first.takeoffUtc === null ? null : epoch(first.takeoffUtc) - liftoff,
    landingErr: truth.noLanding || last.landingUtc === null ? null : epoch(last.landingUtc) - landing,
    fabTakeoff: !!truth.noTakeoff && first.takeoffUtc !== null,
    fabLanding: !!truth.noLanding && last.landingUtc !== null,
    airErrMin: complete && airMinutes !== null ? airMinutes - (landing - liftoff) / 60 : null,
    blockErrMin: complete && blockMinutes !== null ? blockMinutes - (truth.onBlock - truth.offBlock) / 60 : null,
    depTruth: truth.dep ?? "",
    dep: automaticAirport(first.depCandidates),
    arrTruth: truth.arr ?? "",
    arr: automaticAirport(last.arrCandidates),
    unkTakeoff: first.takeoffUtc === null,
    unkLanding: last.landingUtc === null,
    dateOk: truth.noTakeoff || !first.date ? null : first.date === flight.iso(truth.offBlock).slice(0, 10),
    nightTruth,
    night:
      nightTruth !== null && parts.every((p) => p.night.status === "AVAILABLE")
        ? sum(parts.map((p) => p.night.minutes))
        : null,
    dayNight: parts.every((p) => p.dayNight.status === "AVAILABLE"),
  };
}
