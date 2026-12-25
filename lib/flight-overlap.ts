import { formatDateOnly } from "./display-format.ts";

export type FlightTimes={date:unknown;offBlock:unknown;takeoff:unknown;landing:unknown;onBlock:unknown};
export type OverlapFlight=FlightTimes&{id:number;registration:string;departure:string;arrival:string};

const DAY=1440;
const clock=(value:unknown)=>{const match=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value??"").trim());return match?Number(match[1])*60+Number(match[2]):null};
const dayNumber=(value:unknown)=>{const date=String(value??"").trim(),time=/^\d{4}-\d{2}-\d{2}$/.test(date)?Date.parse(`${date}T00:00:00Z`):Number.NaN;return Number.isFinite(time)?time/86_400_000:null};

/** The longest time the record proves the aircraft was in use, in UTC minutes. Without a start and an end it proves nothing. */
export function flightInterval(flight:FlightTimes):[number,number]|null{
  const day=dayNumber(flight.date),start=clock(flight.offBlock)??clock(flight.takeoff),end=clock(flight.onBlock)??clock(flight.landing);
  if(day===null||start===null||end===null||start===end)return null;
  return[day*DAY+start,day*DAY+end+(end<start?DAY:0)];
}

/** A flight that starts exactly when the other one ends does not overlap it. */
export function overlappingFlights<T extends FlightTimes>(flight:FlightTimes,others:readonly T[]):T[]{
  const own=flightInterval(flight);
  if(!own)return[];
  return others.filter(other=>{const times=flightInterval(other);return times!==null&&own[0]<times[1]&&times[0]<own[1]});
}

/** The days on which a flight that overlaps a flight of `date` can start. */
export function overlapDates(date:unknown):string[]{
  const day=dayNumber(date);
  return day===null?[]:[-1,0,1].map(offset=>new Date((day+offset)*86_400_000).toISOString().slice(0,10));
}

export function overlapFlightLabel(flight:OverlapFlight){
  const start=String(flight.offBlock||flight.takeoff),end=String(flight.onBlock||flight.landing);
  return `${formatDateOnly(flight.date)} · ${flight.registration} · ${flight.departure||"—"} → ${flight.arrival||"—"} · ${start}–${end} UTC`;
}
