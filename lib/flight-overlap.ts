import { formatDateOnly } from "./display-format.ts";

export type FlightTimes={date:unknown;offBlock:unknown;takeoff:unknown;landing:unknown;onBlock:unknown};
export type OverlapFlight=FlightTimes&{id:number;registration:string;departure:string;arrival:string};

const DAY=1440;
const text=(value:unknown)=>String(value??"").trim();
const clock=(value:unknown)=>{const match=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(text(value));return match?Number(match[1])*60+Number(match[2]):null};
const isoDay=(day:number)=>new Date(day*86_400_000).toISOString().slice(0,10);
const dayNumber=(value:unknown)=>{
  const date=text(value),day=/^\d{4}-\d{2}-\d{2}$/.test(date)?Date.parse(`${date}T00:00:00Z`)/86_400_000:Number.NaN;
  // JavaScript turns 31 February into 2 March; such a date is not a date.
  return Number.isFinite(day)&&isoDay(day)===date?day:null;
};
const times=(flight:FlightTimes)=>[flight.offBlock,flight.takeoff,flight.landing,flight.onBlock].map(text);

/** A real date, and times that are either blank or HH:MM. */
export const validFlightTimes=(flight:FlightTimes)=>dayNumber(flight.date)!==null&&times(flight).every(value=>!value||clock(value)!==null);
export const hasFlightTime=(flight:FlightTimes)=>times(flight).some(Boolean);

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
  return others.filter(other=>{const interval=flightInterval(other);return interval!==null&&own[0]<interval[1]&&interval[0]<own[1]});
}

/** Records of the same day without any time: they may be the same flight, but nothing can prove or exclude it. */
export function untimedFlights<T extends FlightTimes>(flight:FlightTimes,others:readonly T[]):T[]{
  return hasFlightTime(flight)?others.filter(other=>text(other.date)===text(flight.date)&&!hasFlightTime(other)):[];
}

/** The days on which a flight that overlaps a flight of `date` can start. */
export function overlapDates(date:unknown):string[]{
  const day=dayNumber(date);
  return day===null?[]:[-1,0,1].map(offset=>isoDay(day+offset));
}

export function overlapFlightLabel(flight:OverlapFlight){
  const start=text(flight.offBlock)||text(flight.takeoff),end=text(flight.onBlock)||text(flight.landing);
  return `${formatDateOnly(flight.date)} · ${flight.registration} · ${flight.departure||"—"} → ${flight.arrival||"—"}${start||end?` · ${start}–${end} UTC`:""}`;
}
