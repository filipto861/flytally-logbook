import { overlapFlightLabel,type OverlapFlight } from "@/lib/flight-overlap";
import styles from "./flight-overlap-warning.module.css";

export function FlightOverlapWarning({flights,newTab=false,saved=false}:{flights:readonly OverlapFlight[];newTab?:boolean;saved?:boolean}){
  if(!flights.length)return null;
  return <div className={`connection-notice ${styles.warning}`} data-flight-overlap="">
    <strong>{flights.length===1?"These times overlap another flight in the same aircraft":`These times overlap ${flights.length} other flights in the same aircraft`}</strong>
    <ul>{flights.map(flight=><li key={flight.id}><a href={`/flights/${flight.id}`} {...(newTab?{target:"_blank",rel:"noreferrer"}:{})}>{overlapFlightLabel(flight)}{newTab?" (opens in a new tab)":""}</a></li>)}</ul>
    <small>{saved?"Check whether both records are right. Nothing was changed or merged.":"Check the times, or whether this flight is already recorded. You can still save it."}</small>
  </div>;
}
