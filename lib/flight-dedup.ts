export type FlightIdentity={date:unknown;registration:unknown;offBlock:unknown;takeoff:unknown;departure:unknown;arrival:unknown};

const clean=(value:unknown)=>String(value??"").trim().toUpperCase();

/**
 * The time that tells two flights of one aircraft on one day apart: off-block, or take-off when
 * off-block is blank (gliders and balloons are often logged with take-off and landing only). It is
 * labelled so that a take-off time can never be mistaken for an off-block time.
 */
export function flightStartKey(offBlock:unknown,takeoff:unknown){
  const off=clean(offBlock),air=clean(takeoff);
  return off||(air?`T/O ${air}`:"");
}

// The duplicate checks in SQL compare the same identity:
//   off_block equal AND (off_block is recorded OR takeoff equal)
// and lib/flight-trash.ts builds the same lock text. tests/integration/postgres-duplicate-identity.test.ts
// proves that every path agrees.
export function flightFingerprint(userId:number,flight:FlightIdentity):string{
  return [userId,clean(flight.date),clean(flight.registration),flightStartKey(flight.offBlock,flight.takeoff),clean(flight.departure),clean(flight.arrival)].join("|");
}
