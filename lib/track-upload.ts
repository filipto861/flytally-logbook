import type { FlightEnvelope } from "./track-processing.ts";
import { utcParts } from "./track-time.ts";

/**
 * Vercel functions accept 4.5 MB per request (larger bodies are a beta feature), so the server action
 * limit stays below that. The track limit leaves 512 KB of it for the reviewed form fields and the
 * multipart overhead of up to 20 flights.
 */
export const SERVER_ACTION_BODY_BYTES=4*1024*1024;
export const TRACK_FILE_MAX_BYTES=SERVER_ACTION_BODY_BYTES-512*1024;

/** Used before the upload and again on the server. A larger request would be cut off without a readable error. */
export function trackFileSizeError(bytes:number){
  if(bytes<=TRACK_FILE_MAX_BYTES)return"";
  // Rounded up, so a file just over the limit is not reported as being exactly at it.
  return`This file is ${(Math.ceil(bytes/1024/1024*10)/10).toFixed(1)} MB. GPS files can be up to ${TRACK_FILE_MAX_BYTES/1024/1024} MB. Export one flight instead of the whole log, or use a longer recording interval.`;
}

export type TrackDateCheck={status:"match"}|{status:"unknown"}|{status:"mismatch";flight:string;track:string;/** One sentence for the pilot when a local date explains the difference. */localDateHint:string}
  /** The track is from the flight's date, only the estimated Off-block is not. No time is known to be wrong. */
  |{status:"off-block-day-before";track:string;offBlock:string;dayBefore:string};

/**
 * Does the track belong to the UTC date of this flight record? Only clock times are stored, so the
 * record starts at `date` + `start`. More than half a day away from the recorded take-off means
 * another date. A flight dated by local date around midnight is a mismatch too: with the track's UTC
 * times the record would be a whole day off.
 */
export function trackDateCheck(date:string,start:string,envelope:Pick<FlightEnvelope,"offBlockUtc"|"takeoffUtc">):TrackDateCheck{
  const takeoff=utcParts(envelope.takeoffUtc),from=start||utcParts(envelope.offBlockUtc)?.time;
  if(!takeoff||!from)return{status:"unknown"};
  const flightMillis=Date.parse(`${date.slice(0,10)}T${from}:00Z`),hours=Math.abs(Date.parse(envelope.takeoffUtc!)-flightMillis)/3_600_000;
  // An unreadable stored date gives NaN and must not pass.
  if(hours<=12)return{status:"match"};
  const day=date.slice(0,10),estimated=start?null:utcParts(envelope.offBlockUtc);
  if(estimated&&takeoff.date===day)return{status:"off-block-day-before",track:`${takeoff.date} ${takeoff.time}`,offBlock:estimated.time,dayBefore:estimated.date};
  const dayApart=Math.abs(Date.parse(takeoff.date)-Date.parse(day))===86_400_000;
  return{status:"mismatch",localDateHint:dayApart?"GPS tracks use UTC, so a flight recorded with its local date can be one day off around midnight.":"",flight:[day||"no date",start].filter(Boolean).join(" "),track:`${takeoff.date} ${takeoff.time}`};
}
