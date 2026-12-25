// The one place that turns recency counts into a status, and a status into a label and tone.
// "not-evaluated" means that no rule was checked: it is neutral everywhere, never OK, current or green.

export type RecencyOutcome="ok"|"warning"|"attention"|"not-evaluated";
export type RecencyCounts={evaluatedCount:number;reviewCount:number;dueSoonCount:number};

export function recencyOutcome({evaluatedCount,reviewCount,dueSoonCount}:RecencyCounts):RecencyOutcome{
  return reviewCount?"attention":!evaluatedCount?"not-evaluated":dueSoonCount?"warning":"ok";
}

export type RecencyBadgeClass="status-on"|"status-warning"|"record-status";
const BADGE:Record<RecencyOutcome,RecencyBadgeClass>={ok:"status-on",warning:"status-warning",attention:"status-warning","not-evaluated":"record-status"};

/** Dashboard headline from the stored snapshot; without one nothing is known. The snapshot covers aeroplanes. */
export function dashboardRecencyView(status:RecencyOutcome|null|undefined):{tone:"ok"|"warning"|"review"|"unknown";headline:string}{
  switch(status){
    case"ok":return{tone:"ok",headline:"Last check: OK"};
    case"warning":return{tone:"warning",headline:"Last check: Due soon"};
    case"attention":return{tone:"review",headline:"Last check: Needs review"};
    case"not-evaluated":return{tone:"unknown",headline:"Aeroplane: not evaluated"};
    default:return{tone:"unknown",headline:"Not assessed"};
  }
}

export function recencyPanelView(counts:RecencyCounts):{label:string;badge:RecencyBadgeClass}{
  const outcome=recencyOutcome(counts);
  return{badge:BADGE[outcome],label:{attention:`${counts.reviewCount} REVIEW`,warning:`${counts.dueSoonCount} DUE SOON`,ok:"ALL CURRENT","not-evaluated":"NOTHING EVALUATED"}[outcome]};
}

/** Heading of Licences & recency. Saved records without an issue are not evidence of recency. */
export function recordedStatusView({recencyItems,recencyAttention,recordAttention}:{recencyItems:number;recencyAttention:number;recordAttention:number}):{hero:"needs-attention"|"all-current"|"no-data";title:string;detail:string;label:string;badge:RecencyBadgeClass}{
  const total=recencyAttention+recordAttention,outcome=recencyOutcome({evaluatedCount:recencyItems,reviewCount:total,dueSoonCount:0}),badge=BADGE[outcome];
  if(outcome==="attention")return{hero:"needs-attention",badge,label:"NEEDS ATTENTION",title:total===1?"1 item needs attention":`${total} items need attention`,
    detail:`${[recencyAttention?`${recencyAttention} recency`:"",recordAttention?`${recordAttention} record`:""].filter(Boolean).join(" · ")} require review.`};
  if(outcome==="not-evaluated")return{hero:"no-data",badge,label:"RECENCY NOT EVALUATED",title:"No recency evaluated",detail:"The saved dates show no issue. Recency needs a licence and the ratings you hold."};
  return{hero:"all-current",badge,label:"CURRENT",title:"Everything recorded looks current",detail:"No monitored recency or recorded credential currently shows an issue."};
}
