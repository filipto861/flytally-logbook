// Turns a simulated flight into the points a phone or an ADS-B provider would have recorded.
//
// Noise: correlated GPS error (first-order autoregressive) plus small white noise. Default sigma is
// 4 m for position and 8 m for altitude. The ADS-B models are assumptions about provider data, not
// measurements of any provider.
import { hash, rng } from "./sim.mjs";

// dt: fixed interval, s. jitter: random interval range, s. white/whiteAlt: white noise, m.
// baro: pressure altitude with an unknown QNH offset, 25 ft steps. floor: no reception below this
// height, m. gaps: coverage holes around touchdown (2 = frequent). ground0: altitude 0 on the ground.
// noalt: no altitude at all.
export const SAMPLINGS = {
  s1: { dt: 1 },
  s2: { dt: 2 },
  s5: { dt: 5 },
  s10: { dt: 10 },
  s15: { dt: 15 },
  s30: { dt: 30 },
  s1_rough: { dt: 1, white: 2.5, whiteAlt: 5 }, // poor phone GNSS
  adsb_good: { jitter: [4, 12], baro: 1 }, // good receiver coverage including the ground
  adsb_typ: { jitter: [5, 30], baro: 1, floor: [0, 120], gaps: 1 },
  adsb_low: { jitter: [5, 30], baro: 1, floor: [150, 300], gaps: 2 }, // small airfield, no low coverage
  adsb_ground0: { jitter: [4, 12], baro: 1, ground0: 1 },
  adsb_noalt: { jitter: [5, 30], noalt: 1 },
};

export const DEFAULT_NOISE = { position: 4, altitude: 8 };

export function sample(flight, name, seed, noise = DEFAULT_NOISE) {
  const c = SAMPLINGS[name];
  const r = rng(hash(name) + seed * 7919 + hash(flight.name || ""));
  const start = flight.cut0 ?? 0;
  const end = flight.cut1 ?? flight.t;

  const times = [];
  let t = start + r() * (c.dt || 10);
  while (t <= end) {
    times.push(t);
    t += c.dt || r.u(...c.jitter);
  }

  const floor = c.floor ? r.u(...c.floor) : 0;
  const gaps = [];
  if (c.gaps)
    for (const touchdown of flight.truth.touchdowns)
      if (r() < (c.gaps === 2 ? 0.8 : 0.35)) {
        const length = r.u(60, 180);
        const from = touchdown.t - r.u(0.2, 0.8) * length;
        gaps.push([from, from + length]);
      }

  const qnhOffset = c.baro ? r.u(-180, 180) : 0;
  let ex = r.n() * noise.position;
  let ey = r.n() * noise.position;
  let ez = r.n() * noise.altitude;
  let last = null;
  const out = [];
  for (const q of times) {
    const s = flight.at(q);
    if (last !== null) {
      const k = Math.exp(-(q - last) / 25);
      const kz = Math.exp(-(q - last) / 50);
      ex = ex * k + r.n() * noise.position * Math.sqrt(1 - k * k);
      ey = ey * k + r.n() * noise.position * Math.sqrt(1 - k * k);
      ez = ez * kz + r.n() * noise.altitude * Math.sqrt(1 - kz * kz);
    }
    last = q;
    if (floor && s.z - flight.terr(s.x, s.y) < floor) continue;
    if (gaps.some((g) => q >= g[0] && q <= g[1])) continue;
    if (flight.holes?.some((g) => q >= g[0] && q <= g[1])) continue; // the scenario's own coverage gaps
    const p = flight.latlon(s.x + ex + r.n() * (c.white ?? 0.4), s.y + ey + r.n() * (c.white ?? 0.4));
    let alt = s.z + (c.baro ? qnhOffset + r.n() * 2 : ez + r.n() * (c.whiteAlt ?? 0.8));
    if (c.baro) alt = Math.round(alt / 7.62) * 7.62;
    if ((c.ground0 || flight.groundZero) && s.g) alt = 0;
    if (c.noalt) alt = null;
    out.push({
      lat: +p.lat.toFixed(6),
      lon: +p.lon.toFixed(6),
      alt: alt === null ? null : +alt.toFixed(2),
      time: new Date(Math.round((flight.t0 + q) * 1000)).toISOString(),
    });
  }
  return out;
}
