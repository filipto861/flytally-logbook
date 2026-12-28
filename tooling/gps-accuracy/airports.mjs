// Automatic airport choice for a track edge, as the import form makes it.
//
// nearestCatalogAirports() scans the whole catalogue on every call, which is too slow for thousands
// of runs. rankAirports() is the same ranking limited to airports around the point;
// assertRankingMatchesProduction() proves on every run that the shortcut still gives the same answer.
import "./hooks.mjs";
const { nearestCatalogAirports, searchAirportCatalog } = await import("../../lib/airport-catalog.ts");
const { selectAutomaticAirport } = await import("../../lib/airport-selection.ts");
const { airportCandidateScore } = await import("../../lib/track-processing.ts");

const catalogue = [];
for (let page = 1, pages = 1; page <= pages; page++) {
  const result = searchAirportCatalog("", page, 100);
  pages = result.pages;
  catalogue.push(...result.rows);
}

const cells = new Map();
/** Catalogue airports within roughly 100 km (also handed to detectors as context.around). */
export function around(lat, lon) {
  const key = `${Math.round(lat)}|${Math.round(lon)}`;
  if (!cells.has(key))
    cells.set(
      key,
      catalogue.filter((a) => Math.abs(a.lat - Math.round(lat)) < 1.2 && Math.abs(a.lon - Math.round(lon)) < 1.8),
    );
  return cells.get(key);
}

function rankAirports(candidates) {
  if (!candidates.length) return [];
  const best = new Map();
  for (const airport of around(candidates[0].lat, candidates[0].lon)) {
    const { distanceKm, score } = airportCandidateScore(candidates, airport);
    if (distanceKm > 20) continue;
    const item = { ident: airport.ident, distanceKm: Math.round(distanceKm * 10) / 10, score };
    const previous = best.get(airport.ident);
    if (!previous || score < previous.score) best.set(airport.ident, item);
  }
  return [...best.values()]
    .sort((a, b) => a.score - b.score || a.distanceKm - b.distanceKm || a.ident.localeCompare(b.ident))
    .slice(0, 3);
}

export const automaticAirport = (candidates) => selectAutomaticAirport(rankAirports(candidates))?.ident ?? "";

export function assertRankingMatchesProduction(candidates) {
  const ours = rankAirports(candidates).map((a) => a.ident).join();
  const production = nearestCatalogAirports(candidates, 20, 3).map((a) => a.ident).join();
  if (ours !== production) throw new Error(`Airport shortcut differs from lib/airport-catalog.ts: ${ours} / ${production}`);
}
