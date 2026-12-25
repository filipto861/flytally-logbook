// Kinematic flight simulator: builds a flight from straight legs and procedures and records the
// true lift-off, touchdown and block times while doing so.
//
// Local frame: metres, origin at the departure airfield, x along its runway heading, z = altitude MSL.
// Changing anything here (even the order of random draws) changes every simulated track, so it
// requires a deliberate new baseline (see README.md).
export const KT = 0.514444; // m/s per knot

// Seeded generator (mulberry32). rng() is uniform [0,1), rng.n() standard normal, rng.u(a,b) uniform [a,b).
export function rng(seed) {
  let a = seed >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f.n = () => Math.sqrt(-2 * Math.log(1 - f())) * Math.cos(2 * Math.PI * f());
  f.u = (a, b) => a + (b - a) * f();
  return f;
}
// FNV-1a, turns scenario and sampling names into seeds.
export const hash = (s) => {
  let h = 2166136261;
  for (const c of s) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

// Generic airframes. Airspeeds in knots: vr rotate, vc climb, cruise, down downwind, fin final,
// td touchdown, taxi. vs = climb rate m/s, acc = take-off acceleration m/s2, pat = circuit height m.
export const TYPES = {
  UL: { vr: 38, vc: 58, vs: 3, cruise: 78, down: 68, fin: 50, td: 37, taxi: 8, acc: 1.6, pat: 200 },
  C172: { vr: 55, vc: 75, vs: 3.3, cruise: 105, down: 88, fin: 65, td: 52, taxi: 11, acc: 1.8, pat: 300 },
  TP: { vr: 92, vc: 130, vs: 8, cruise: 230, down: 145, fin: 112, td: 95, taxi: 15, acc: 2.6, pat: 450 },
  JET: { vr: 118, vc: 160, vs: 11, cruise: 330, down: 170, fin: 125, td: 110, taxi: 18, acc: 2.7, pat: 450 },
  GLIDER: { vr: 42, vc: 62, vs: 2.8, cruise: 52, down: 55, fin: 52, td: 38, taxi: 0, acc: 1.5, pat: 220 },
};

export class Flight {
  constructor({ airport, rwy = 60, t0, wind = 0, slope = 0 }) {
    // wind: headwind on runway heading, kt
    this.ap = airport;
    this.h = (rwy * Math.PI) / 180;
    this.t0 = Date.parse(t0) / 1000;
    this.t = 0;
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.ground = true;
    this.v = 0;
    this.wind = wind * KT;
    this.slope = slope;
    this.elev = airport.elev;
    this.pieces = [];
    this.fields = [{ x: 0, y: 0, elev: airport.elev, slope, ident: airport.ident }];
    this.truth = {
      touchdowns: [],
      liftoffs: [],
      offBlock: null,
      onBlock: null,
      dep: airport.ident,
      arr: null,
      goArounds: 0,
      flights: 1,
    };
  }
  // terrain: elevation of the nearest known field; slope applies along the runway only
  field(x, y) {
    let b = null,
      d = Infinity;
    for (const f of this.fields) {
      const q = Math.hypot(x - f.x, y - f.y);
      if (q < d) {
        d = q;
        b = f;
      }
    }
    return b;
  }
  terr(x, y) {
    const f = this.field(x, y),
      s = Math.max(-700, Math.min(700, x - f.x));
    return f.elev + f.slope * s;
  }
  agl(x, y, h) {
    return this.terr(x, y) + h;
  }
  // append a piece of dt seconds; fn(seconds into the piece) returns the state {x, y, z, g: on ground}
  add(dt, fn) {
    const t0 = this.t;
    this.pieces.push({ t0, t1: t0 + dt, fn });
    this.t += dt;
    const e = fn(dt);
    this.x = e.x;
    this.y = e.y;
    this.z = e.z;
    this.ground = e.g;
  }
  wait(dt) {
    const { x, y, z, ground } = this;
    this.add(dt, () => ({ x, y, z, g: ground }));
    this.v = 0;
    return this;
  }
  // straight leg; speed (kt airspeed) linear from current to v; h = AGL target or null to stay on ground
  go(x, y, { v, v0 = null, h = null, msl = null, ground = false, air = true }) {
    const X = this.x,
      Y = this.y,
      Z = this.z,
      d = Math.hypot(x - X, y - Y);
    if (d < 0.01) return this;
    const w = air ? (this.wind * (x - X)) / d : 0,
      a = Math.max(0.3, v0 === null ? this.v : v0 * KT),
      b = Math.max(0.3, v * KT);
    const ga = Math.max(0.3, a - w),
      gb = Math.max(0.3, b - w),
      T = (2 * d) / (ga + gb),
      zt = ground ? null : msl !== null ? msl : this.agl(x, y, h);
    this.add(T, (t) => {
      const s = (ga * t + ((gb - ga) * t * t) / (2 * T)) / d,
        xx = X + (x - X) * s,
        yy = Y + (y - Y) * s;
      return { x: xx, y: yy, z: ground ? this.terr(xx, yy) : Z + (zt - Z) * s, g: ground };
    });
    this.v = b;
    return this;
  }
  now() {
    return this.t;
  }
  liftoff() {
    this.truth.liftoffs.push(this.t);
    return this;
  }
  touch(kind) {
    this.truth.touchdowns.push({ t: this.t, kind, x: this.x, y: this.y });
    return this;
  }
  // state at time t
  at(t) {
    let lo = 0,
      hi = this.pieces.length - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.pieces[m].t1 < t) lo = m + 1;
      else hi = m;
    }
    const p = this.pieces[lo];
    return p.fn(Math.max(0, Math.min(p.t1 - p.t0, t - p.t0)));
  }
  latlon(x, y) {
    const c = Math.cos(this.h),
      s = Math.sin(this.h),
      n = x * c - y * s,
      e = x * s + y * c;
    return {
      lat: this.ap.lat + n / 111195,
      lon: this.ap.lon + e / (111195 * Math.cos((this.ap.lat * Math.PI) / 180)),
    };
  }
  local(lat, lon) {
    const n = (lat - this.ap.lat) * 111195,
      e = (lon - this.ap.lon) * 111195 * Math.cos((this.ap.lat * Math.PI) / 180),
      c = Math.cos(this.h),
      s = Math.sin(this.h);
    return { x: n * c + e * s, y: -n * s + e * c };
  }
  iso(t) {
    return new Date((this.t0 + t) * 1000).toISOString();
  }
}

// ---------- procedures (f = Flight, T = airframe from TYPES, r = rng) ----------
export const THR = -450; // threshold x; runway spans about 900-2400 m
export function taxiOut(f, T, r, min = r.u(4, 11)) {
  f.x = -150;
  f.y = -160;
  f.z = f.terr(f.x, f.y);
  const pre = r.u(20, 90);
  f.wait(pre);
  f.truth.offBlock = f.now();
  const y0 = f.y;
  f.go(THR, y0, { v: T.taxi, ground: true, air: false });
  f.go(THR, -40, { v: T.taxi, ground: true, air: false });
  const used = f.now() - f.truth.offBlock;
  f.wait(Math.max(20, min * 60 - used));
  f.go(THR, 0, { v: T.taxi * 0.7, ground: true, air: false });
  f.wait(8);
  return f;
}
export function takeoff(f, T) {
  const vr = T.vr * KT,
    w = f.wind,
    g = Math.max(5, vr - w),
    d = (g * g) / (2 * T.acc);
  f.v = 0;
  const x0 = f.x;
  f.go(x0 + d, f.y, { v: T.vr, v0: f.wind / KT + 0.5, ground: true });
  f.liftoff();
  const c = T.vc * KT - w;
  f.go(f.x + c * 4, f.y, { v: T.vc * 0.92, h: 5 });
  return f;
}
export function climbOut(f, T, h = T.pat) {
  const c = Math.max(8, T.vc * KT - f.wind),
    x = Math.max(f.x + c * ((h - 5) / T.vs) * 0.7, THR + 1300);
  const hh = Math.min(h, 5 + ((x - f.x) / c) * T.vs);
  f.go(x, f.y, { v: T.vc, h: hh });
  return f;
}
export function circuit(f, T, r, h = T.pat) {
  const side = -(r.u(1000, 1500) * Math.max(1, T.down / 90));
  climbOut(f, T, h);
  f.go(f.x, side, { v: T.down, h });
  const fd = (h - 15) / Math.tan((3.6 * Math.PI) / 180);
  f.go(THR - fd * 0.75, side, { v: T.down, h });
  f.go(THR - fd * 0.85, 0, { v: T.fin * 1.08, h: h * 0.82 });
  return f;
}
export function shortFinal(f, T, to = 8) {
  f.go(THR, 0, { v: T.fin, h: to });
  return f;
}
export function flareTouch(f, T, kind) {
  f.go(THR + T.fin * KT * 4, 0, { v: (T.fin + T.td) / 2, h: 1 });
  f.go(f.x + T.td * KT * 4, 0, { v: T.td, h: 0 });
  f.touch(kind);
  return f;
}
export function rollGo(f, T) {
  const w = T.td * KT;
  f.go(f.x + Math.max(10, w * 0.85 - f.wind) * 7, 0, { v: T.td * 0.78, ground: true });
  const a = T.td * 0.78 * KT - f.wind,
    b = T.vr * KT - f.wind,
    d = Math.max(20, (b * b - a * a) / (2 * T.acc * 0.8));
  f.go(f.x + d, 0, { v: T.vr, ground: true });
  f.liftoff();
  f.go(f.x + Math.max(8, T.vc * KT - f.wind) * 4, 0, { v: T.vc * 0.92, h: 5 });
  return f;
}
export function rollStop(f, T) {
  const w = Math.max(3, T.td * KT - f.wind),
    dec = T.td > 80 ? 2 : 1.3;
  f.go(f.x + (w * w) / (2 * dec), 0, { v: Math.max(1.5, f.wind / KT + 1), ground: true });
  f.v = 0.8;
  return f;
}
export function taxiIn(f, T, r, min = r.u(2, 6)) {
  const s = f.now();
  f.go(f.x, -60, { v: T.taxi, ground: true, air: false });
  f.go(-150, -160, { v: T.taxi, ground: true, air: false });
  f.go(-150, -170, { v: 2, ground: true, air: false });
  const left = min * 60 - (f.now() - s);
  if (left > 0) f.wait(0.01);
  f.truth.onBlock = f.now();
  f.truth.arr = f.field(f.x, f.y).ident;
  f.wait(r.u(20, 120));
  return f;
}
export function land(f, T, r) {
  shortFinal(f, T);
  flareTouch(f, T, "full");
  rollStop(f, T);
  return taxiIn(f, T, r);
}
// cross-country cruise to another airfield whose runway shares our heading
export function cruiseTo(f, T, r, ap, altAgl) {
  const p = f.local(ap.lat, ap.lon);
  f.fields.push({ x: p.x, y: p.y, elev: ap.elev, slope: ap.slope || 0, ident: ap.ident });
  const base = Math.max(f.elev, ap.elev) + altAgl;
  const c = T.vc * KT,
    need = ((base - f.z) / T.vs) * c;
  const dx = p.x - f.x,
    dy = p.y - f.y,
    D = Math.hypot(dx, dy),
    k = Math.min(0.35, need / D);
  f.go(f.x + dx * k, f.y + dy * k, { v: T.vc, msl: base });
  const n = Math.max(4, Math.round(D / 4000)),
    sx = f.x,
    sy = f.y,
    fd = altAgl / Math.tan((3.6 * Math.PI) / 180) + 3000;
  const ex = p.x + THR - fd,
    ey = p.y;
  for (let i = 1; i <= n; i++)
    f.go(sx + ((ex - sx) * i) / n + r.n() * 60, sy + ((ey - sy) * i) / n + r.n() * 60, {
      v: T.cruise * (1 + r.n() * 0.02),
      msl: base + r.n() * 12,
    });
  const T2 = T.pat,
    fd2 = (T2 - 15) / Math.tan((3.6 * Math.PI) / 180);
  f.go(p.x + THR - fd2, p.y, { v: T.fin * 1.2, msl: ap.elev + T2 });
  return p;
}
export function landAt(f, T, r, p) {
  // land at field centred p
  const sh = { x: p.x, y: p.y };
  f.go(sh.x + THR, sh.y, { v: T.fin, h: 8 });
  f.go(f.x + T.fin * KT * 4, sh.y, { v: (T.fin + T.td) / 2, h: 1 });
  f.go(f.x + T.td * KT * 4, sh.y, { v: T.td, h: 0 });
  f.touch("full");
  const w = Math.max(3, T.td * KT - f.wind),
    dec = T.td > 80 ? 2 : 1.3;
  f.go(f.x + (w * w) / (2 * dec), sh.y, { v: Math.max(1.5, f.wind / KT + 1), ground: true });
  f.v = 0.8;
  f.go(f.x, sh.y - 60, { v: T.taxi || 4, ground: true, air: false });
  f.go(sh.x - 150, sh.y - 160, { v: T.taxi || 4, ground: true, air: false });
  f.truth.onBlock = f.now();
  f.truth.arr = f.field(f.x, f.y).ident;
  f.wait(r.u(20, 120));
  return f;
}
