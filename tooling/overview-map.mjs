// Rebuild with the two source files listed in docs/logbook-interface.md.
import { readFileSync, writeFileSync } from "node:fs";

const [, , boundaries, gazetteer] = process.argv;
const borders = [];
const cities = [];
const round = value => Math.round(value * 10000) / 10000;

for (const { geometry, properties } of JSON.parse(readFileSync(boundaries, "utf8")).features) {
  if (!properties.FEATURECLA.startsWith("International boundary")) continue;
  const lines = geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;
  for (const line of lines) {
    // Split at the relief's outer margin. Keep the final point of each segment.
    let segment = [];
    for (const [lon,lat] of line) {
      if (lon < -1 || lon > 26 || lat < 42 || lat > 55) {
        if (segment.length > 1) borders.push(segment);
        segment = [];
        continue;
      }
      segment.push([round(lon),round(lat)]);
    }
    if (segment.length > 1) borders.push(segment);
  }
}

for (const row of readFileSync(gazetteer, "utf8").split("\n")) {
  const [, name,,, lat, lon,, type,,,,,,, population] = row.split("\t");
  if (!(+lon >= 0 && +lon <= 25.32 && +lat >= 43 && +lat <= 54.2)) continue;
  if (!/^PPL(C|A[1-5]?)?$/.test(type) || +population < 15000 || name.length > 21) continue;
  cities.push({name, lon:round(lon), lat:round(lat), population:+population});
}
cities.sort((a,b) => b.population - a.population);
if (!cities.length || !borders.length) throw Error("Missing map data");
writeFileSync("data/overview-map.json", JSON.stringify({borders,cities}) + "\n");
