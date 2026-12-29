import Link from "next/link";
import { getCatalogAirport, type CatalogAirport } from "@/lib/airport-catalog";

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
  const scale=Math.min(5,460/Math.abs(dx),112/Math.abs(dy));
  const x=300-(a.x+b.x)*scale/2,y=105-(a.y+b.y)*scale/2;
  const width=2304*scale,height=1536*scale;
  if(!Number.isFinite(x+y)||x>0||y>0||x+width<600||y+height<200)return null;
  const start=[300-dx*scale/2,105-dy*scale/2],end=[600-start[0],210-start[1]];
  const path=`M${start} Q${300+dy*scale*.12} ${105-Math.abs(dx)*scale*.18} ${end}`;
  const separate=Math.hypot(dx,dy)*scale>22;
  return <figure className="ft-route">
    <Link href={`/flights/${id}`}><svg viewBox="0 0 600 200" role="img"
      aria-label={`Airport locations for ${departure} to ${arrival}. Schematic only.`}
      style={{
        backgroundImage:"url(/flight-relief.webp)",
        backgroundSize:`${width/6}% ${height/2}%`,
        backgroundPosition:`${width===600?0:100*x/(600-width)}% ${height===200?0:100*y/(200-height)}%`
      }}>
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
    <figcaption>Route illustration · Mapzen Terrain · EU-DEM / Copernicus · NASA SRTM</figcaption>
  </figure>;
}
