// The production pipeline as the import form runs it: suggested splits applied, then every part
// evaluated. A detector adapter exports detect(points, context) and returns this shape.
import "../hooks.mjs";
const track = await import("../../../lib/track-processing.ts");
const twilight = await import("../../../lib/civil-twilight.ts");
const landing = await import("../../../lib/landing-detection.ts");
const { catalogAirfieldsNear } = await import("../../../lib/airport-catalog.ts");
const { utcParts } = await import("../../../lib/track-time.ts");

/** The airfields the server would send for one flight. */
export const airfieldsFor = (part) =>
  catalogAirfieldsNear(landing.airfieldLookupPoints(part), landing.AIRFIELD_RADIUS_KM).map((airport) => ({
    lat: airport.lat,
    lon: airport.lon,
    elevationM: airport.elevationFt === null ? null : airport.elevationFt * 0.3048,
  }));

// The repository's test tracks (context.fixture) are neutral shapes that were moved away from any
// airfield, so they are measured without the airfield check.
export function detect(points, { fixture = false } = {}) {
  const parts = track.splitPoints(points, track.suggestedSplits(points));
  return {
    importable: parts.every(track.hasAirborneMovement),
    quality: track.trackQuality(points),
    parts: parts.map((part) => {
      const envelope = track.flightEnvelope(part);
      const { touches, possible } = fixture
        ? { touches: track.touchAndGoEvents(part), possible: [] }
        : landing.detectLandings(part, airfieldsFor(part));
      return {
        takeoffUtc: envelope.takeoffUtc,
        landingUtc: envelope.landingUtc,
        offBlockUtc: envelope.offBlockUtc,
        onBlockUtc: envelope.onBlockUtc,
        tng: touches.map(({ time, signal }) => ({ time, signal })),
        possible: possible.map(({ time }) => ({ time })),
        landings: 1 + touches.length,
        date: utcParts(envelope.offBlockUtc)?.date ?? null,
        depCandidates: envelope.departureCandidates,
        arrCandidates: envelope.arrivalCandidates,
        dayNight: twilight.gpsLandingDayNightSuggestion(part),
        night: twilight.gpsNightMinutesSuggestion(part),
      };
    }),
  };
}
