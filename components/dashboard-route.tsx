import Link from "next/link";
import { catalogAirfieldsNear, getCatalogAirport, type CatalogAirport } from "@/lib/airport-catalog";

// Local Web Mercator relief starts at tile (64, 41), zoom 7.
function project({lat,lon}:CatalogAirport){
  return {
    x:(lon+180)/360*32768-64*256,
    y:(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*16384-41*256
  };
}

export function DashboardRoute({departure,arrival,id}:{departure:string;arrival:string;id:number}){
  if(!departure||!arrival)return null;
  const from=getCatalogAirport(departure),to=getCatalogAirport(arrival);
  if(!from||!to)return null;
  const a=project(from),b=project(to);
  const dx=b.x-a.x,dy=b.y-a.y;
  const local=from.ident===to.ident;
  const scale=Math.min(local?1.15:3,460/Math.abs(dx),112/Math.abs(dy));
  const x=300-(a.x+b.x)*scale/2,y=105-(a.y+b.y)*scale/2;
  const width=2304*scale,height=1536*scale;
  if(!Number.isFinite(x+y)||x>0||y>0||x+width<600||y+height<200)return null;
  const start=[300-dx*scale/2,105-dy*scale/2],end=[600-start[0],210-start[1]];
  const path=`M${start} Q${300+dy*scale*.12} ${105-Math.abs(dx)*scale*.18} ${end}`;
  const separate=Math.hypot(dx,dy)*scale>22;
  // Context for a circuit or a short leg. Other airport labels are landmarks only.
  const places:{x:number;y:number;name:string}[]=[];
  if(!separate||scale>1){
    const nearby=catalogAirfieldsNear([from,to],100)
      .filter(p=>p.type==="large_airport"||p.type==="medium_airport")
      .sort((a,b)=>a.type.localeCompare(b.type));
    for(const place of nearby){
      const point=project(place),px=x+point.x*scale,py=y+point.y*scale;
      const name=place.municipality||place.ident;
      if(name.length>18||px<72||px>528||py<24||py>176)continue;
      if([start,end].some(([cx,cy])=>Math.abs(cx-px)<110&&Math.abs(cy-py)<55))continue;
      if(places.some(p=>p.name===name||Math.abs(px-p.x)<145&&Math.abs(py-p.y)<46))continue;
      places.push({x:px,y:py,name});
      if(places.length===4)break;
    }
  }
  return <figure className={local?"ft-route ov-local":"ft-route"}>
    <Link href={`/flights/${id}`}><span className="ov-relief" style={{
        backgroundImage:"url(/flight-relief.webp)",
        backgroundSize:`${width/6}% ${height/2}%`,
        backgroundPosition:`${width===600?0:100*x/(600-width)}% ${height===200?0:100*y/(200-height)}%`
      }}/>
      <svg viewBox="0 0 600 200" role="img"
      aria-label={`Airport locations for ${departure} to ${arrival}. Schematic only.`}>
      {places.map(p=><text x={p.x} y={p.y} key={p.name} textAnchor="middle" fontSize="14" fontWeight="500" fill="#435972" stroke="#ffffffc0" strokeWidth="3" paintOrder="stroke">{p.name}</text>)}
      {separate&&<g fill="none"><path d={path} stroke="white" strokeWidth="7"/><path d={path} stroke="#0063ce" strokeWidth="4"/></g>}
      {(separate?[start,end]:[start]).map(([cx,cy],i)=><g key={i}>
        <circle cx={cx} cy={cy} r="9" stroke="white" strokeWidth="3" fill="#0063ce"/>
        <circle cx={cx} cy={cy} r="3" fill="white"/>
        {(Math.abs(dx*scale)>100||Math.abs(dy*scale)>70||departure===arrival)&&
          <text x={cx} y={cy>145?cy-18:cy+32} fill="#17202e" stroke="white" paintOrder="stroke" strokeWidth="5" textAnchor="middle" fontWeight="650" fontSize="18">
            {(i?arrival:departure).slice(0,8)}
          </text>}
      </g>)}
    </svg></Link>
    <figcaption>{local?"Airport location":"Route illustration"} · Mapzen Terrain · EU-DEM / Copernicus · NASA SRTM</figcaption>
  </figure>;
}
