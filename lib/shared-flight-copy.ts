import { canInviteAsPic,coPilotPossible,crewRoleCredits,normalizeCrewRole,normalizePicCommanderBasis } from "./crew.ts";
import { pilotInCommandName } from "./logbook-print.ts";
import { pilotFlyingApplies } from "./pilot-flying.ts";
import { isSelfPicRole } from "./role-crew.ts";
import { sharedFlightCreditMinutes } from "./shared-flight-credit.ts";

const text=(value:unknown)=>String(value??"").trim();

/**
 * What the invited pilot's own record says about roles, names, remarks, function time and movements. These
 * can differ from the source flight, so the review and the copy both take them from here. All other flight
 * data is copied as certified. `row` is the certified source flight with participant_role,
 * pic_commander_basis, source_name and participant_name.
 * Returns null when the invited role does not fit the source flight, so that no copy could be certified.
 */
export function sharedFlightCopy(row:Record<string,unknown>){
  const participantRole=normalizeCrewRole(row.participant_role);if(!participantRole)return null;
  const sourceRole=text(row.role).toUpperCase(),sourceName=text(row.source_name),participantName=text(row.participant_name);
  const pic=participantRole==="PIC",instructor=participantRole==="INSTRUCTOR",role=instructor?"FI":participantRole;
  const picCommanderBasis=pic?(normalizePicCommanderBasis(row.pic_commander_basis)??"CERTIFIED_SOURCE_COMMANDER"):null;
  if(picCommanderBasis==="RECIPIENT_ACCOUNT"&&!canInviteAsPic(sourceRole))return null;
  if(picCommanderBasis==="CERTIFIED_SOURCE_COMMANDER"&&(sourceRole!=="SAFETY PILOT"||!text(row.commander)))return null;
  if(participantRole==="CO-PILOT"&&!coPilotPossible(row))return null;
  // In PIC, FI and examiner roles the invited pilot is the PIC, under the name of their own account.
  // In every other role it is the PIC recorded on the source flight; "SELF" there means the source pilot.
  const recorded=pilotInCommandName(row,sourceName),self=isSelfPicRole(role);
  const commander=self?participantName:recorded.toUpperCase()==="SELF"?sourceName:recorded;
  if(self&&!commander)return null;
  const credit=crewRoleCredits(participantRole,sharedFlightCreditMinutes(row));
  // Who was flying is this pilot's own answer. Where it is asked, the copy arrives unanswered instead of taking over the source pilot's.
  const asksPilotFlying=pilotFlyingApplies({evidence:row.evidence,regulatoryCategory:row.regulatory_category,aircraftClass:row.aircraft_class}),movement=(value:unknown)=>asksPilotFlying?0:Number(value)||0;
  return{
    participantRole,role,instructor,pic,picCommanderBasis,commander,
    note:pic?text(row.note):instructor?`FI entry linked to ${sourceName}'s verified training flight`:`Shared flight with ${sourceName}`,
    pic_minutes:credit.pic,copilot_minutes:credit.copilot,instructor_minutes:credit.instructor,
    movement_evidence_recorded:!asksPilotFlying&&Boolean(row.movement_evidence_recorded),
    takeoffs_day:movement(row.takeoffs_day),takeoffs_night:movement(row.takeoffs_night),
    approaches_day:movement(row.approaches_day),approaches_night:movement(row.approaches_night),
  };
}
