import type { KmlPoint } from "./track-processing.ts";

/** Tells two recordings apart (cyrb53 of every point). It is not a security check. */
export function trackDigest(points:KmlPoint[]){
  let a=0xdeadbeef,b=0x41c6ce57;
  for(const point of points)for(const letter of `${point.time}|${point.lat}|${point.lon}|${point.alt};`){const code=letter.charCodeAt(0);a=Math.imul(a^code,2654435761);b=Math.imul(b^code,1597334677)}
  a=Math.imul(a^(a>>>16),2246822507)^Math.imul(b^(b>>>13),3266489909);b=Math.imul(b^(b>>>16),2246822507)^Math.imul(a^(a>>>13),3266489909);
  return`${points.length}-${(4294967296*(2097151&b)+(a>>>0)).toString(36)}`;
}
