type Row=Record<string,unknown>;
const text=(value:unknown)=>String(value??"").trim();
const instant=(value:unknown)=>{const raw=text(value),time=new Date(raw).getTime();return Number.isNaN(time)?raw:String(time)};
function object(value:unknown):Row|null{
  if(typeof value==="string")try{value=JSON.parse(value)}catch{return null}
  return value&&typeof value==="object"&&!Array.isArray(value)?value as Row:null;
}

/**
 * The certified flight inside an archived revision of a voided flight, or null when the archive row does not
 * match itself or its tombstone. `snapshot_data` holds the whole flight_certified_revisions row, with the flight
 * nested in its own `snapshot_data`. A row whose `snapshot_data` is the flight itself is accepted as well. The
 * archives are immutable, so every reader has to know both.
 */
export function voidedRevisionSnapshot(archive:Row,tombstone:Row|undefined):Row|null{
  const stored=object(archive.snapshot_data);
  if(!stored||!tombstone)return null;
  let flight:Row|null=stored;
  if("snapshot_data" in stored){
    const same=text(stored.id)===text(archive.source_revision_id)&&text(stored.flight_id)===text(tombstone.original_flight_id)&&text(stored.user_id)===text(tombstone.user_id)
      &&Number(stored.revision_number)===Number(archive.revision_number)&&text(stored.certification_hash)===text(archive.certification_hash)
      &&Number(stored.certification_version||1)===Number(archive.certification_version||1)&&instant(stored.certified_at)===instant(archive.certified_at)
      &&instant(stored.superseded_at)===instant(archive.superseded_at)&&text(stored.correction_reason)===text(archive.correction_reason);
    flight=same?object(stored.snapshot_data):null;
  }
  const revision=Number(archive.revision_number||0);
  return flight&&text(flight.id)===text(tombstone.original_flight_id)&&text(flight.user_id)===text(tombstone.user_id)&&Number(flight.record_revision||1)===revision
    &&revision>=1&&revision<Number(tombstone.record_revision||1)?flight:null;
}

/** Whether a tombstone holds exactly this certified revision: as the voided flight itself or among its archived revisions. */
export function tombstoneHoldsRevision(tombstone:Row,archivedRevisions:readonly Row[],revision:unknown,hash:unknown):boolean{
  const wanted=(number:unknown,stored:unknown)=>Boolean(text(hash))&&Number(number||1)===Number(revision||1)&&text(stored)===text(hash);
  return wanted(tombstone.record_revision,tombstone.certification_hash)
    ||archivedRevisions.some(row=>text(row.voided_flight_id)===text(tombstone.id)&&wanted(row.revision_number,row.certification_hash));
}
