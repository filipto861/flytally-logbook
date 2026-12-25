// The production pipeline as the import form runs it: suggested splits applied, then every part
// evaluated. A detector adapter exports detect(points, context) and returns this shape.
import "../hooks.mjs";
const track = await import("../../../lib/track-processing.ts");
const twilight = await import("../../../lib/civil-twilight.ts");
const { utcParts } = await import("../../../lib/track-time.ts");

export function detect(points) {
  const parts = track.splitPoints(points, track.suggestedSplits(points));
  return {
    importable: parts.every(track.hasAirborneMovement),
    quality: track.trackQuality(points),
    parts: parts.map((part) => {
      const envelope = track.flightEnvelope(part);
      return {
        takeoffUtc: envelope.takeoffUtc,
        landingUtc: envelope.landingUtc,
        offBlockUtc: envelope.offBlockUtc,
        onBlockUtc: envelope.onBlockUtc,
        tng: track.touchAndGoEvents(part).map(({ time, signal }) => ({ time, signal })),
        landings: track.landingCount(part),
        date: utcParts(envelope.offBlockUtc)?.date ?? null,
        depCandidates: envelope.departureCandidates,
        arrCandidates: envelope.arrivalCandidates,
        dayNight: twilight.gpsLandingDayNightSuggestion(part),
        night: twilight.gpsNightMinutesSuggestion(part),
      };
    }),
  };
}
