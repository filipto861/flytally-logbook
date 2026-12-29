import assert from "node:assert/strict";
import test from "node:test";
import { overviewMap } from "../lib/overview-map.ts";

const sazena = {lat:50.324699,lon:14.2589};

test("Overview places a local flight in context without inventing a track",()=>{
  const map = overviewMap(sazena,sazena,true);
  assert.ok(map);
  assert.equal(map.path,"");
  assert.equal(map.markers.length,1);
  assert.match(map.borders,/^M[\d.-]+,[\d.-]+L/);
  for (const labels of [map.cities,map.compactCities]) {
    const prague = labels.find(p=>p.name==="Prague");
    assert.ok(prague && prague.x>300 && prague.y>105);
    assert.ok(labels.some(p=>p.name==="Dresden" && p.y<105));
  }
  assert.ok(map.compactCities.length<=5 && map.cities.length<=10);
});

test("Overview preserves both airport markers on an international route",()=>{
  const map = overviewMap(sazena,{lat:51.13,lon:13.77},false);
  assert.ok(map);
  assert.equal(map.markers.length,2);
  assert.ok(map.borders && map.path && map.showCodes);
  assert.ok(!map.borders.includes("NaN"));
  assert.ok(map.markers[0].y>map.markers[1].y);
});

test("Overview omits the illustration outside the available terrain",()=>{
  assert.equal(overviewMap(sazena,{lat:40.64,lon:-73.78},false),null);
});

test("Local flights near the relief edge retain a map when a closer view fits",()=>{
  const paris = {lat:49.01,lon:2.55};
  const map = overviewMap(paris,paris,true);
  assert.ok(map && map.x<=0 && map.x+map.width>=600);
  assert.ok(map.cities.some(p=>p.name==="Paris"));
});
