import geography from "../data/overview-map.json" with { type: "json" };

type Position = {lat:number; lon:number};
type Point = {x:number; y:number};
type Box = {left:number; top:number; right:number; bottom:number};

// Web Mercator, zoom 7, origin at tile (64, 41) in flight-relief.webp.
function project({lat,lon}:Position):Point {
  return {
    x:lon / 360 * 32768,
    y:(1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * 16384 - 41 * 256
  };
}

const borders = geography.borders.map(line => line.map(([lon,lat]) => project({lon,lat})));
const cities = geography.cities.map(city => ({...project(city),name:city.name}));

function overlaps(a:Box,b:Box) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function borderPath(screen:(p:Point)=>Point) {
  // Send only visible segments to the browser. Preserve crossings with both ends outside.
  const frame = {left:-2,top:-2,right:602,bottom:202};
  let path = "";
  for (const line of borders) {
    let a = screen(line[0]), drawing = false;
    for (let i=1;i<line.length;i++) {
      const b = screen(line[i]);
      const visible = overlaps(frame,{
        left:Math.min(a.x,b.x),right:Math.max(a.x,b.x),
        top:Math.min(a.y,b.y),bottom:Math.max(a.y,b.y)
      });
      if (visible) {
        if (!drawing) path += `M${a.x},${a.y}`;
        path += `L${b.x},${b.y}`;
      }
      drawing = visible;
      a = b;
    }
  }
  return path;
}

function cityLabels(screen:(p:Point)=>Point, reserved:Box[], compact:boolean) {
  const size = compact ? 21 : 15;
  const labels = [];
  // Largest settlements first. Try both sides of the dot before skipping a name.
  for (const city of cities) {
    const {x,y} = screen(city);
    if (x<14 || x>586 || y<size || y>200-size) continue;
    const width = Math.ceil(city.name.length * size * .61) + 12;
    for (const side of [1,-1]) {
      const box = {
        left:x-(side<0 ? width : 6), right:x+(side>0 ? width : 6),
        top:y-size*.72, bottom:y+size*.72
      };
      if (box.left<9 || box.right>591 || reserved.some(other=>overlaps(box,other))) continue;
      labels.push({x,y,name:city.name,side});
      reserved.push({left:box.left-14,right:box.right+14,top:box.top-7,bottom:box.bottom+7});
      break;
    }
    if (labels.length >= (compact ? 5 : 10)) break;
  }
  return labels;
}

export function overviewMap(from:Position,to:Position,local:boolean) {
  const a=project(from), b=project(to);
  const dx=b.x-a.x, dy=b.y-a.y;
  // Keep the wider regional view for circuits, zooming in near the edge of the relief.
  const scale=local
    ? [.8,1.15,2,3].find(s=>a.x*s>=300 && (2304-a.x)*s>=300 && a.y*s>=105 && (1536-a.y)*s>=95)
    : Math.min(3,460/Math.abs(dx),112/Math.abs(dy));
  if (!scale) return null;
  const x=300-(a.x+b.x)*scale/2, y=105-(a.y+b.y)*scale/2;
  const width=2304*scale, height=1536*scale;
  if (!Number.isFinite(x+y) || x>0 || y>0 || x+width<600 || y+height<200) return null;

  const screen = (p:Point) => ({
    x:Math.round((x+p.x*scale)*10)/10, y:Math.round((y+p.y*scale)*10)/10
  });
  const start=screen(a), end=screen(b);
  const separate=Math.hypot(dx,dy)*scale>22;
  const showCodes=local || Math.abs(dx*scale)>130 || Math.abs(dy*scale)>70;
  const markers=(separate ? [start,end] : [start]).map(p=>({
    ...p, labelY:p.y<=105 ? p.y-23 : p.y+29
  }));
  const reserved:Box[]=[];
  for (const p of markers) {
    reserved.push({left:p.x-16,right:p.x+16,top:p.y-11,bottom:p.y+11});
    if (showCodes) reserved.push({left:p.x-62,right:p.x+62,top:p.labelY-23,bottom:p.labelY+11});
  }
  const cx=300+dy*scale*.12, cy=105-Math.abs(dx)*scale*.18;
  const path=separate ? `M${start.x},${start.y} Q${cx},${cy} ${end.x},${end.y}` : "";
  if (separate) {
    // Protect the curved route itself while leaving space on either side for cities.
    for (let i=1;i<48;i++) {
      const t=i/48, u=1-t;
      const px=u*u*start.x+2*t*u*cx+t*t*end.x;
      const py=u*u*start.y+2*t*u*cy+t*t*end.y;
      reserved.push({left:px-9,right:px+9,top:py-9,bottom:py+9});
    }
  }
  return {
    x,y,width,height,markers,showCodes,path,borders:borderPath(screen),
    cities:cityLabels(screen,[...reserved],false),compactCities:cityLabels(screen,reserved,true)
  };
}
