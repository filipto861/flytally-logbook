/** After a change that is done although the recency overview could not be refreshed with it (`?recency=later`). */
export function RecencyRefreshNote({recency}:{recency?:string}){
  return recency==="later"?<p className="muted" role="status">Your change is saved, but the recency overview could not be refreshed yet. It will be refreshed later.</p>:null;
}
