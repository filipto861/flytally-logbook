/** Leaflet renders string tooltips as HTML. Names and codes are pilot-entered, so pass them as a text element. */
export function mapTooltipText(text:string):HTMLElement{
  const node=document.createElement("span");
  node.textContent=text;
  return node;
}
