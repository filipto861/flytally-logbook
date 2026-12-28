// The labelled flights. Every entry of SCENARIOS is a function (rng) => Flight.
//
// The airfields are public aerodrome reference points and are only used as places to fly from. No
// scenario is copied from a real flight.
import * as S from "./sim.mjs";
const { KT, TYPES, Flight, THR } = S;
const airfield = (ident, lat, lon, ft) => ({ ident, lat, lon, elev: ft * 0.3048 });
const AP = {
  LKLT: airfield("LKLT", 50.131401, 14.5256, 909),
  LKBE: airfield("LKBE", 49.740799, 14.6447, 1319),
  LKKV: airfield("LKKV", 50.202999, 12.915, 1989),
  LKPR: airfield("LKPR", 50.100874, 14.259911, 1247),
  LKTB: airfield("LKTB", 49.151276, 16.693972, 778),
  LKMT: airfield("LKMT", 49.696301, 18.111099, 844),
  LKHB: airfield("LKHB", 49.597198, 15.5492, 1519),
  LKRA: airfield("LKRA", 50.4039, 13.7519, 879),
  LKSZ: airfield("LKSZ", 50.324699, 14.2589, 761),
  LSZS: airfield("LSZS", 46.5341, 9.88411, 5600),
  LFLJ: airfield("LFLJ", 45.397531, 6.63498, 6583),
  KBDU: airfield("KBDU", 40.039101, -105.226025, 5288),
  YSBK: airfield("YSBK", -33.923618, 150.990792, 29),
  LKKL: airfield("LKKL", 50.112801, 14.0897, 1421),
};
const DAY = "2026-06-14T09:12:00Z";
// start a flight on a random runway heading; o overrides airfield, start time, wind or slope
const mk = (o, r) => new Flight({ airport: AP.LKLT, rwy: r.u(0, 360), t0: DAY, ...o });
// n intermediate landings (kind "tg" = rolling touch-and-go, "stop" = stop-and-go) and a full stop
const circuits =
  (n, kind, tn, o = {}) =>
  (r) => {
    const T = TYPES[tn],
      f = mk(o, r);
    S.taxiOut(f, T, r);
    S.takeoff(f, T);
    for (let i = 0; i < n; i++) {
      S.circuit(f, T, r);
      S.shortFinal(f, T);
      S.flareTouch(f, T, kind);
      if (kind === "stop") {
        S.rollStop(f, T);
        f.wait(r.u(15, 50));
        S.takeoff(f, T);
      } else S.rollGo(f, T);
    }
    S.circuit(f, T, r);
    S.land(f, T, r);
    return f;
  };
const goAround =
  (h, tn = "C172") =>
  (r) => {
    const T = TYPES[tn],
      f = mk({}, r);
    S.taxiOut(f, T, r);
    S.takeoff(f, T);
    S.circuit(f, T, r);
    f.go(THR + (h < 30 ? 0 : -300), 0, { v: T.fin, h });
    f.go(f.x + 100, 0, { v: T.fin, h: h * 0.9 });
    f.truth.goArounds++;
    S.circuit(f, T, r);
    S.land(f, T, r);
    return f;
  };
const lowPass = (tn, v, h) => (r) => {
  const T = TYPES[tn],
    f = mk({}, r);
  S.taxiOut(f, T, r);
  S.takeoff(f, T);
  S.circuit(f, T, r);
  f.go(THR, 0, { v, h });
  f.go(THR + 800, 0, { v, h });
  f.truth.goArounds++;
  S.circuit(f, T, r);
  S.land(f, T, r);
  return f;
};
// cross-country from airfield a to b
const xc =
  (a, b, tn, o = {}, alt = 700) =>
  (r) => {
    const T = TYPES[tn],
      f = mk({ airport: AP[a], ...o }, r);
    S.taxiOut(f, T, r);
    S.takeoff(f, T);
    S.climbOut(f, T);
    const p = S.cruiseTo(f, T, r, AP[b], alt);
    S.landAt(f, T, r, p);
    return f;
  };
// local flight without intermediate landings; tail continues the log after landing
const local =
  (tn, o, min = 12, tail) =>
  (r) => {
    const T = TYPES[tn],
      f = mk(o, r);
    S.taxiOut(f, T, r);
    S.takeoff(f, T);
    S.climbOut(f, T);
    const R = (T.cruise * KT * min * 60) / 4;
    f.go(f.x + R, R * 0.1, { v: T.cruise, h: 600 });
    f.go(f.x, R, { v: T.cruise, h: 620 });
    f.go(-R * 0.4, R, { v: T.cruise, h: 590 });
    f.go(THR - 3400, 0, { v: T.down, h: T.pat });
    S.land(f, T, r);
    tail?.(f, T, r);
    return f;
  };
// glider helpers
const thermal = (f, secs, vs, r, v = 48) => {
  const R = r.u(70, 130),
    X = f.x,
    Y = f.y,
    Z = f.z,
    w = (v * KT) / R,
    drift = r.u(-3, 3);
  f.add(secs, (t) => ({
    x: X + R * Math.sin(w * t) + drift * t,
    y: Y + R * (1 - Math.cos(w * t)),
    z: Z + vs * t + 6 * Math.sin(t / 17),
    g: false,
  }));
  f.v = v * KT;
};
const gliderLand = (f, T, r) => {
  f.go(THR - 700, -500, { v: T.down, h: 180 });
  f.go(THR - 1100, 0, { v: T.fin, h: 120 });
  S.shortFinal(f, T, 8);
  S.flareTouch(f, T, "full");
  S.rollStop(f, T);
  f.truth.onBlock = f.now();
  f.truth.arr = f.field(f.x, f.y).ident;
  f.wait(r.u(60, 240));
};
const soaring = (f, T, r, n) => {
  for (let i = 0; i < n; i++) {
    thermal(f, r.u(150, 330), r.u(1.2, 2.6), r);
    const h = Math.max(260, f.z - f.elev - r.u(120, 330));
    const a = r.u(0, 6.28),
      d = r.u(2500, 5000);
    f.go(f.x + Math.cos(a) * d, f.y + Math.sin(a) * d, { v: 58, h });
  }
};
const glider =
  (launch, n, landout = false) =>
  (r) => {
    const T = TYPES.GLIDER,
      f = mk({ airport: landout ? AP.LKRA : AP.LKHB }, r);
    f.x = THR;
    f.y = 0;
    f.z = f.terr(THR, 0);
    f.wait(r.u(60, 300));
    f.truth.offBlock = f.now();
    if (launch === "winch") {
      f.go(f.x + 45, 0, { v: 42, v0: 1, ground: true });
      f.liftoff();
      f.go(f.x + 90, 0, { v: 55, h: 20 });
      f.go(f.x + 350, 0, { v: 52, h: r.u(320, 420) });
    } else {
      S.takeoff(f, T);
      f.go(f.x + 2500, 300, { v: 62, h: 220 });
      f.go(f.x - 500, 2600, { v: 62, h: 500 });
    }
    if (n) soaring(f, T, r, n);
    if (landout) {
      f.go(f.x + 9000, f.y + 7000, { v: 56, h: 200 });
      const p = { x: f.x + 1800, y: f.y, elev: f.elev - 35, slope: 0, ident: "" };
      f.fields.push(p);
      f.go(p.x - 300, p.y, { v: 50, h: 8 });
      f.go(p.x - 200, p.y, { v: 42, h: 0.5 });
      f.go(p.x - 150, p.y, { v: T.td, h: 0 });
      f.touch("full");
      f.go(p.x - 20, p.y, { v: 1, ground: true });
      f.truth.onBlock = f.now();
      f.truth.arr = "";
      f.wait(400);
    } else gliderLand(f, T, r);
    return f;
  };
const heli = (n) => (r) => {
  const f = mk({ airport: AP.LKKL }, r);
  f.x = -150;
  f.y = -160;
  f.z = f.terr(f.x, f.y);
  f.wait(180);
  f.truth.offBlock = f.now() - 120;
  f.liftoff();
  f.v = 0;
  f.add(6, (t) => ({ x: -150, y: -160, z: f.elev + t * 0.4, g: false }));
  f.go(0, 0, { v: 12, v0: 2, h: 3 });
  f.go(60, 0, { v: 4, h: 3 });
  f.go(700, 0, { v: 60, h: 60 });
  f.go(9000, 4000, { v: 100, h: 450 });
  for (let i = 0; i < n; i++) {
    const p = { x: f.x + 5000, y: f.y + 1500, elev: f.elev + r.u(-60, 80), slope: 0, ident: "" };
    f.fields.push(p);
    f.go(p.x - 900, p.y, { v: 60, h: 120 });
    f.go(p.x - 40, p.y, { v: 12, h: 8 });
    f.go(p.x, p.y, { v: 2, h: 3 });
    f.add(5, (t) => ({ x: p.x, y: p.y, z: p.elev + 3 * (1 - t / 5), g: t >= 5 }));
    f.touch(i < n - 1 ? "stop" : "full");
    f.wait(r.u(60, 85));
    if (i < n - 1) {
      f.liftoff();
      f.v = 0;
      f.add(5, (t) => ({ x: p.x, y: p.y, z: p.elev + t * 0.6, g: false }));
      f.go(p.x + 500, p.y, { v: 60, v0: 2, h: 50 });
      f.go(p.x + 4000, p.y, { v: 95, h: 350 });
    }
  }
  f.truth.onBlock = f.now();
  f.truth.arr = "";
  f.wait(60);
  return f;
};
const balloon = (r) => {
  const f = mk({ airport: AP.LKBE }, r);
  f.x = -100;
  f.y = -100;
  f.z = f.terr(-100, -100);
  f.wait(240);
  f.truth.offBlock = f.now();
  f.liftoff();
  const a = r.u(0, 6.28),
    leg = (d, v, h) => f.go(f.x + Math.cos(a) * d, f.y + Math.sin(a) * d, { v, h, air: false });
  f.v = 2;
  leg(250, 6, 120);
  leg(1500, 8, 350);
  leg(2500, 9, 150);
  leg(1000, 8, 40);
  leg(2500, 9, 400);
  leg(1800, 7, 100);
  leg(300, 5, 0);
  f.touch("full");
  f.wait(1);
  f.ground = true;
  f.truth.onBlock = f.now();
  f.truth.arr = "";
  f.wait(500);
  return f;
};
// log that starts after take-off or ends before landing
const cut = (sc, mode) => (r) => {
  const f = sc(r);
  if (mode === "start") {
    f.cut0 = f.truth.liftoffs[0] + 300;
    f.truth.noTakeoff = true;
    f.truth.dep = null;
  } else {
    f.cut1 = f.truth.touchdowns.at(-1).t - 240;
    f.truth.noLanding = true;
    f.truth.arr = null;
  }
  return f;
};
// rejected take-off, taxi back, then a normal circuit
const rto = (r) => {
  const T = TYPES.C172,
    f = mk({}, r);
  S.taxiOut(f, T, r, 10);
  const d = 300;
  f.go(f.x + d, 0, { v: 46, v0: 1, ground: true });
  f.go(f.x + 260, 0, { v: 3, ground: true });
  f.go(f.x, -60, { v: 9, ground: true });
  f.go(THR, -60, { v: 12, ground: true });
  f.go(THR, 0, { v: 6, ground: true });
  f.wait(60);
  S.takeoff(f, T);
  S.circuit(f, T, r);
  S.land(f, T, r);
  return f;
};
// the phone keeps logging in a car after the flight
const car = (f, T, r) => {
  let a = r.u(0, 6.28);
  for (let i = 0; i < 14; i++) {
    a += r.n() * 0.4;
    const d = r.u(700, 1500);
    f.go(f.x + Math.cos(a) * d, f.y + Math.sin(a) * d, { v: r.u(25, 48), ground: true, air: false });
  }
};
// low sightseeing with repeated descents to 85-125 m above ground
const sight = (r) => {
  const T = TYPES.UL,
    f = mk({}, r);
  S.taxiOut(f, T, r);
  S.takeoff(f, T);
  S.climbOut(f, T);
  for (let i = 0; i < 9; i++)
    f.go(f.x + r.u(900, 1700), f.y + r.n() * 500, {
      v: r.u(58, 72),
      h: i % 2 ? r.u(170, 230) : r.u(85, 125),
    });
  f.go(f.x - 2000, f.y + 3000, { v: 75, h: 250 });
  f.go(THR - 3000, 0, { v: 68, h: 200 });
  S.land(f, T, r);
  return f;
};
// two flights in one log, 25 minutes on the apron between them
const twoFlights = (r) => {
  const T = TYPES.C172,
    f = mk({}, r);
  S.taxiOut(f, T, r);
  S.takeoff(f, T);
  S.circuit(f, T, r);
  S.shortFinal(f, T);
  S.flareTouch(f, T, "full");
  S.rollStop(f, T);
  f.go(f.x, -60, { v: 10, ground: true, air: false });
  f.go(-150, -160, { v: 10, ground: true, air: false });
  f.wait(1500);
  f.go(THR, -100, { v: 10, ground: true, air: false });
  f.wait(120);
  f.go(THR, 0, { v: 8, ground: true, air: false });
  f.wait(5);
  S.takeoff(f, T);
  S.circuit(f, T, r);
  S.land(f, T, r);
  f.truth.flights = 2;
  return f;
};
// full-stop landing, taxi back to the threshold, take off again
const taxiBack = (r) => {
  const T = TYPES.C172,
    f = mk({}, r);
  S.taxiOut(f, T, r);
  S.takeoff(f, T);
  for (let i = 0; i < 2; i++) {
    S.circuit(f, T, r);
    S.shortFinal(f, T);
    S.flareTouch(f, T, "stop");
    S.rollStop(f, T);
    f.go(f.x, -60, { v: 9, ground: true, air: false });
    f.go(THR, -60, { v: 13, ground: true, air: false });
    f.go(THR, 0, { v: 6, ground: true, air: false });
    f.wait(20);
    S.takeoff(f, T);
  }
  S.circuit(f, T, r);
  S.land(f, T, r);
  return f;
};

// ---------- patterns seen in real ADS-B exports, rebuilt from scratch (nothing is traced) ----------
// a coverage gap around every intermediate touchdown; most of the gap may lie before or after it
const touchdownGaps = (sc) => (r) => {
  const f = sc(r);
  f.holes = f.truth.touchdowns.slice(0, -1).map(({ t }) => {
    const length = r.u(25, 80);
    const from = t - r.u(0.2, 0.8) * length;
    return [from, from + length];
  });
  return f;
};
// the source writes altitude 0 for "on the ground" next to real elevations
const groundZero = (sc) => (r) => Object.assign(sc(r), { groundZero: true });
// Work far from any airfield. The runway heading is fixed so that the working area is more than 8 km
// from every catalogue airfield; pattern() flies it around (x, y).
const awayFromFields =
  (tn, pattern) =>
  (r) => {
    const T = TYPES[tn],
      f = mk({ airport: AP.LKBE, rwy: 140 }, r);
    S.taxiOut(f, T, r);
    S.takeoff(f, T);
    S.climbOut(f, T);
    const X = 12500,
      Y = -1500;
    f.go(X - 3000, Y, { v: T.cruise, h: 500 });
    pattern(f, T, r, X, Y);
    f.go(X - 3000, Y + 1500, { v: T.cruise, h: 500 });
    f.go(THR - 3400, 0, { v: T.down, h: T.pat });
    S.land(f, T, r);
    return f;
  };
// steep turns and climbs with height changes of 35 to 90 m, well above the ground
const airwork = (f, T, r, X, Y) => {
  const base = r.u(350, 600);
  for (let i = 0; i < 10; i++)
    f.go(X + r.u(-1500, 1500), Y + r.u(-1500, 1500), { v: r.u(T.vc, T.down), h: base + (i % 2 ? 0 : r.u(35, 90)) });
};
// practice approaches to a meadow, broken off at 8 to 25 m
const lowApproach = (f, T, r, X, Y) => {
  for (let i = 0; i < 2; i++) {
    f.go(X - 1500, Y, { v: T.down, h: 150 });
    f.go(X, Y, { v: T.fin, h: r.u(8, 25) });
    f.go(X + 200, Y, { v: T.fin, h: r.u(8, 25) });
    f.go(X + 1800, Y, { v: T.vc, h: 160 });
    f.go(X, Y + 1500, { v: T.down, h: 200 });
  }
  f.truth.goArounds += 2;
};
// a full stop and taxi back that the receiver never sees: only the approach and the next climb are recorded
const stopInGap = (r) => {
  const T = TYPES.C172,
    f = mk({}, r);
  S.taxiOut(f, T, r);
  S.takeoff(f, T);
  S.circuit(f, T, r);
  S.shortFinal(f, T);
  S.flareTouch(f, T, "stop");
  S.rollStop(f, T);
  const from = f.now() - r.u(0, 6);
  f.go(f.x, -60, { v: 9, ground: true, air: false });
  f.go(THR, -60, { v: 13, ground: true, air: false });
  f.wait(r.u(30, 400));
  f.go(THR, 0, { v: 6, ground: true, air: false });
  f.holes = [[from, f.now() + r.u(0, 6)]];
  S.takeoff(f, T);
  S.circuit(f, T, r);
  S.land(f, T, r);
  return f;
};
// coverage ends around the last touchdown and returns only for the last moments of the log, on the stand
const landingThenGap = (r) => {
  const f = circuits(1, "tg", "C172")(r);
  f.wait(r.u(60, 700));
  f.holes = [[f.truth.touchdowns.at(-1).t + r.u(-20, 5), f.now() - r.u(2, 12)]];
  return f;
};
// local flight, then circuits; the log starts in the cruise or ends in the last circuit's downwind
const airborneEdge = (mode) => (r) => {
  const T = TYPES.C172,
    f = mk({}, r);
  S.taxiOut(f, T, r);
  S.takeoff(f, T);
  S.climbOut(f, T);
  const R = T.cruise * KT * 150;
  f.go(f.x + R, R * 0.1, { v: T.cruise, h: 600 });
  if (mode === "start") f.cut0 = f.now();
  f.go(f.x, R, { v: T.cruise, h: 620 });
  f.go(THR - 3400, 0, { v: T.down, h: T.pat });
  for (let i = 0; i < 2; i++) {
    S.shortFinal(f, T);
    S.flareTouch(f, T, "tg");
    S.rollGo(f, T);
    S.circuit(f, T, r);
  }
  if (mode === "end") {
    f.cut1 = f.now() - 60;
    f.truth.noLanding = true;
  } else f.truth.noTakeoff = true;
  S.land(f, T, r);
  f.truth[mode === "start" ? "dep" : "arr"] = null;
  return f;
};

/** Scenarios that gate.mjs also checks one by one. */
export const REAL_PATTERNS = {
  gap_touchdown_tg3_c172: touchdownGaps(circuits(3, "tg", "C172")),
  gap_touchdown_tg3_ul: touchdownGaps(circuits(3, "tg", "UL")),
  ground_zero_tg3_c172: groundZero(circuits(3, "tg", "C172")),
  ground_zero_stop2_c172: groundZero(circuits(2, "stop", "C172")),
  airwork_away_c172: awayFromFields("C172", airwork),
  airwork_away_ul: awayFromFields("UL", airwork),
  low_approach_away_ul: awayFromFields("UL", lowApproach),
  stop_in_gap_c172: stopInGap,
  ground_zero_after_gap_c172: groundZero(landingThenGap),
  airborne_start_tg2: airborneEdge("start"),
  airborne_end_tg2: airborneEdge("end"),
};

export const SCENARIOS = {
  full_stop_c172: local("C172", {}),
  full_stop_ul: local("UL", {}),
  tg1_c172: circuits(1, "tg", "C172"),
  tg3_c172: circuits(3, "tg", "C172"),
  tg6_c172: circuits(6, "tg", "C172"),
  tg3_ul: circuits(3, "tg", "UL"),
  tg6_ul: circuits(6, "tg", "UL"),
  tg3_turboprop: circuits(3, "tg", "TP", { airport: AP.LKMT }),
  tg2_jet: circuits(2, "tg", "JET", { airport: AP.LKMT }),
  tg3_ul_headwind20: circuits(3, "tg", "UL", { wind: 20 }),
  tg3_c172_headwind20: circuits(3, "tg", "C172", { wind: 20 }),
  tg3_hot_high_slope: circuits(3, "tg", "C172", { airport: AP.LSZS, slope: 0.02 }),
  tg1_altiport_slope12: circuits(1, "tg", "UL", { airport: AP.LFLJ, slope: 0.1 }),
  stop_and_go2_c172: circuits(2, "stop", "C172"),
  taxi_back2_c172: taxiBack,
  two_flights: twoFlights,
  goaround_15m: goAround(15),
  goaround_50m: goAround(50),
  goaround_15m_ul: goAround(15, "UL"),
  lowpass_5m_fast_c172: lowPass("C172", 95, 5),
  lowpass_5m_slow_ul: lowPass("UL", 62, 5),
  xc_same_elev: xc("LKLT", "LKSZ", "C172"),
  xc_up_LKLT_LKKV: xc("LKLT", "LKKV", "C172"),
  xc_down_LKKV_LKLT: xc("LKKV", "LKLT", "C172"),
  xc_up_ul_LKLT_LKHB: xc("LKLT", "LKHB", "UL", {}, 450),
  xc_turboprop: xc("LKTB", "LKMT", "TP", {}, 1800),
  xc_jet: xc("LKPR", "LKMT", "JET", {}, 3000),
  sightseeing_low_ul: sight,
  rejected_takeoff: rto,
  phone_log_then_car: local("UL", {}, 10, car),
  truncated_start: cut(local("C172", {}), "start"),
  truncated_end: cut(local("C172", {}), "end"),
  glider_winch_short: glider("winch", 0),
  glider_winch_soaring: glider("winch", 5),
  glider_aerotow_soaring: glider("tow", 6),
  glider_landout: glider("winch", 4, true),
  heli_1_offairport: heli(1),
  heli_3_offairport: heli(3),
  balloon_free: balloon,
  utc_midnight: local("C172", { t0: "2026-06-14T23:35:00Z" }, 14),
  local_midnight_prague: local("C172", { t0: "2026-06-14T21:45:00Z" }, 14),
  us_mountain_evening: circuits(2, "tg", "C172", { airport: AP.KBDU, t0: "2026-06-15T01:20:00Z" }),
  au_sydney_morning: circuits(2, "tg", "C172", { airport: AP.YSBK, t0: "2026-06-14T22:30:00Z" }),
  twilight_crossing: local("C172", { t0: "2026-10-10T16:25:00Z" }, 28),
  night_circuits: circuits(3, "tg", "C172", { t0: "2026-10-10T19:10:00Z" }),
  ...REAL_PATTERNS,
};
