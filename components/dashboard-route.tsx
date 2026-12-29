import Link from "next/link";
import { getCatalogAirport } from "@/lib/airport-catalog";
import { overviewMap } from "@/lib/overview-map";

type Labels = NonNullable<ReturnType<typeof overviewMap>>["cities"];

function Places({places,compact=false}:{places:Labels;compact?:boolean}) {
  return <g className={compact ? "ov-cities compact" : "ov-cities"} fontSize={compact ? 21 : 15}>
    {places.map(({x,y,name,side})=><g key={`${x},${y}`} transform={`translate(${x} ${y})`}>
      <circle r={compact ? 4 : 3} />
      <text x={side*(compact ? 10 : 7)} y=".34em" textAnchor={side>0 ? "start" : "end"}>{name}</text>
    </g>)}
  </g>;
}

export function DashboardRoute({departure,arrival,id}:{departure:string;arrival:string;id:number}) {
  if (!departure || !arrival) return null;
  const from=getCatalogAirport(departure), to=getCatalogAirport(arrival);
  if (!from || !to) return null;
  const local=from.ident===to.ident;
  const map=overviewMap(from,to,local);
  if (!map) return null;
  const {x,y,width,height,path,borders,markers,showCodes}=map;

  return <figure className="ft-route">
    <Link href={`/flights/${id}`}>
      <span className="ov-relief" style={{
        backgroundImage:"url(/flight-relief.webp)",
        backgroundSize:`${width/6}% ${height/2}%`,
        backgroundPosition:`${width===600?0:100*x/(600-width)}% ${height===200?0:100*y/(200-height)}%`
      }}/>
      <svg viewBox="0 0 600 200" role="img"
        aria-label={`Airport locations for ${departure} to ${arrival}. Schematic only.`}>
        {borders && <path className="ov-borders" d={borders} fill="none" strokeLinejoin="round"/>}
        <Places places={map.cities}/>
        <Places places={map.compactCities} compact/>
        {path && <g fill="none">
          <path d={path} stroke="white" strokeWidth="7"/>
          <path d={path} className="ov-leg" stroke="#0063ce" strokeWidth="4"/>
        </g>}
        {markers.map(({x,y,labelY},i)=><g key={i}>
          <circle cx={x} cy={y} r="9" stroke="white" strokeWidth="3" fill="#0063ce"/>
          <circle cx={x} cy={y} r="3" fill="white"/>
          {showCodes && <text className="ov-code" x={x} y={labelY} textAnchor="middle">
            {(i ? arrival : departure).slice(0,8)}
          </text>}
        </g>)}
      </svg>
    </Link>
    <figcaption>{local ? "Airport location" : "Route illustration"} · Mapzen Terrain · EU-DEM / Copernicus · NASA SRTM · Natural Earth · <a href="https://www.geonames.org/">GeoNames</a> <a href="https://creativecommons.org/licenses/by/4.0/">CC BY</a></figcaption>
  </figure>;
}
