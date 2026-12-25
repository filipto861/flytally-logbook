/** What a form action answers. An action that redirects or throws answers nothing. */
export type FormResult={
  error?:string;
  success?:string;
  /** Where the record is that the answer is about. */
  link?:{href:string;label:string};
  /** The record changed after this form was opened. Nothing was saved. */
  stale?:boolean;
  /** The version of the record this save produced, for the next save from the same form. */
  version?:string;
};

/** The refusal of a save that is based on an older copy of `what`, for example "flight". */
export const staleRecord=(what:string)=>({
  stale:true as const,
  error:`This ${what} was changed after you opened it here, in another tab, on another device or by an earlier save of yours. Nothing was saved now, and your entries are still in the form. Reload to see the current ${what}.`,
});

/** The refusal to certify content the pilot has not seen. */
export const CHANGED_BEFORE_CERTIFYING=(what:string)=>`This ${what} changed since you opened it. Review it again before certifying.`;

/** The version a form was opened with. A form that does not send one is refused, never trusted. */
export const formVersion=(form:FormData,name="rowVersion")=>{const value=form.get(name);return typeof value==="string"&&value!==""?value:null};
