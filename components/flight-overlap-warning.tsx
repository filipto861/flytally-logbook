import type { FlightOverlaps } from "@/lib/data/flight-overlaps";
import { overlapFlightLabel,type OverlapFlight } from "@/lib/flight-overlap";
import styles from "./flight-overlap-warning.module.css";

export function FlightOverlapWarning({overlapping,untimed,newTab=false,saved=false}:FlightOverlaps&{newTab?:boolean;saved?:boolean}){
  if(!overlapping.length&&!untimed.length)return null;
  const list=(flights:OverlapFlight[])=><ul>{flights.map(flight=><li key={flight.id}><a href={`/flights/${flight.id}`} {...(newTab?{target:"_blank",rel:"noreferrer"}:{})}>{overlapFlightLabel(flight)}{newTab?" (opens in a new tab)":""}</a></li>)}</ul>;
  return <div className={`connection-notice ${styles.warning}`} data-flight-overlap="">
    {overlapping.length?<><strong>{overlapping.length===1?"These times overlap another flight in the same aircraft":`These times overlap ${overlapping.length} other flights in the same aircraft`}</strong>{list(overlapping)}</>:null}
    {untimed.length?<><strong>{untimed.length===1?"A flight in this aircraft on this date has no times recorded":`${untimed.length} flights in this aircraft on this date have no times recorded`}</strong>{list(untimed)}</>:null}
    <small>{saved?"Check whether the records are right and not the same flight. Nothing was changed or merged.":"Check the times, or whether this flight is already recorded. You can still save it."}</small>
  </div>;
}
