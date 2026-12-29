// One-off, public, read-only sample. Node 24, no FlyTally credentials or storage.
// Up to 27 metered lookups plus at most two short rate-limit retries.
// Never log aircraft IDs, positions or raw responses.
import { setTimeout as wait } from "node:timers/promises";

const areas = [["Central Bohemia", 50, 14], ["Alps", 47.26, 11.34], ["Florida", 28.1, -81.8]];
const types = new Set("C150 C152 C172 C182 C206 P28A P28B P28R PA28 DA20 DA40 DA42 SR20 SR22 RV7 RV8 RV9 EV97 WT9 BR23 P200 P208 PS28 HR20 DR40 R22 R44 R66".split(" "));
const median = xs => {
  if (!xs.length) return null;
  const sorted = xs.slice().sort((a, b) => a - b);
  return (sorted[Math.floor((xs.length - 1) / 2)] + sorted[Math.floor(xs.length / 2)]) / 2;
};
let requests = 0;
let retries = 0;
async function get(path) {
  if (requests++) await wait(7000);
  const response = await fetch("https://api.adsb.lol" + path, {
    signal: AbortSignal.timeout(20000), redirect: "error",
  });
  const retryAfter = response.headers.get("retry-after");
  if (response.status === 429 && retries < 2 && /^\d+$/.test(retryAfter ?? "") && Number(retryAfter) <= 120) {
    retries++;
    await response.body?.cancel();
    await wait(Number(retryAfter) * 1000);
    return get(path);
  }
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) throw Error("HTTP " + response.status + " Retry-After " + response.headers.get("retry-after"));
  return response.json();
}

for (const [area, lat, lon] of areas) {
  const utc = new Date().toISOString();
  const snapshot = await get("/v2/point/" + lat + "/" + lon + "/60");
  if (!Array.isArray(snapshot?.ac)) throw Error("Missing aircraft list");
  const candidates = snapshot.ac.filter(a => types.has(a.t) && /^[a-f0-9]{6}$/i.test(a.hex)
    && Number.isFinite(a.lat) && Number.isFinite(a.lon) && Number.isFinite(a.alt_baro)
    && a.alt_baro < 10000 && a.gs > 25);
  const sample = candidates.sort((a,b) => a.hex.localeCompare(b.hex)).slice(0,8);
  const rows = [];
  for (const plane of sample) {
    const data = await get("/1/trace/full/" + plane.hex);
    if (!data) continue;
    if (data.icao?.toLowerCase() !== plane.hex.toLowerCase() || !Number.isFinite(data.timestamp)
      || !Array.isArray(data.trace)) throw Error("Unexpected trace format");
    const points = data.trace.filter(p => [p[0],p[1],p[2]].every(Number.isFinite));
    if (points.length < 2) continue;
    const gaps = points.slice(1).map((p,i) => p[0] - points[i][0]);
    rows.push({
      count: points.length,
      sameReg: Boolean(plane.r) && plane.r === data.r,
      ground: points.some(p => p[3] === "ground"),
      mlat: points.some(p => p[9] === "mlat"),
      adsb: points.some(p => p[9]?.startsWith("adsb")),
      geometric: points.some(p => Number.isFinite(p[10]) || ((p[6] & 8) && Number.isFinite(p[3]))),
      over60: gaps.some(g => g > 60),
      interval: median(gaps),
      span: (points.at(-1)[0] - points[0][0]) / 60,
      previousUTC: (data.timestamp + points[0][0]) * 1000 < Date.parse(utc.slice(0,10) + "T00:00:00Z"),
    });
  }
  console.log(JSON.stringify({
    area, utc, candidates: candidates.length, sampled: sample.length, usable: rows.length,
    ...Object.fromEntries(["sameReg","ground","mlat","adsb","geometric","over60","previousUTC"]
      .map(key => [key, rows.filter(row => row[key]).length])),
    medianPoints: median(rows.map(r => r.count)), medianIntervalSec: median(rows.map(r => r.interval)),
    maxSpanMin: rows.length ? Math.round(Math.max(...rows.map(r => r.span))) : null,
  }));
}
console.log({requests});
