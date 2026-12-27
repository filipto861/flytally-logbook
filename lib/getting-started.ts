export type GettingStartedStep={key:"aircraft"|"flight"|"licence";done:boolean};

/**
 * The first steps of a new pilot, ticked only by records that exist. The list ends for good with a flight
 * and a licence: by then the pilot has found the way, also when the aircraft was archived later.
 */
export const gettingStartedDone=({hasFlight,licences}:{hasFlight:boolean;licences:number})=>hasFlight&&licences>0;

/** Returns nothing when the list is finished or when it is not known whether an aircraft exists. */
export function gettingStartedSteps({hasFlight,licences,aircraft}:{hasFlight:boolean;licences:number;aircraft:number|null}):GettingStartedStep[]{
  if(aircraft===null||gettingStartedDone({hasFlight,licences}))return[];
  return[{key:"aircraft",done:aircraft>0},{key:"flight",done:hasFlight},{key:"licence",done:licences>0}];
}
