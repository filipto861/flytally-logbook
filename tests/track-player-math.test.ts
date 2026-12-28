import assert from "node:assert/strict";
import test from "node:test";
import { chartPolyline,elapsedHours,median,trackBearing,trackLegKm } from "../lib/track-player-math.ts";

test("track leg is a great-circle distance in km",()=>{
  assert.equal(trackLegKm({lat:50,lon:14},{lat:50,lon:14}),0);
  assert.ok(Math.abs(trackLegKm({lat:50,lon:14},{lat:51,lon:14})-111.195)<.01);
  assert.ok(Math.abs(trackLegKm({lat:0,lon:179.5},{lat:0,lon:-179.5})-111.195)<.01,"crosses the antimeridian on the short side");
});

test("bearing runs clockwise from north",()=>{
  const from={lat:0,lon:0};
  assert.equal(trackBearing(from,{lat:1,lon:0}),0);
  assert.ok(Math.abs(trackBearing(from,{lat:0,lon:1})-90)<1e-9);
  assert.ok(Math.abs(trackBearing(from,{lat:-1,lon:0})-180)<1e-9);
  assert.ok(Math.abs(trackBearing(from,{lat:0,lon:-1})-270)<1e-9);
});

test("elapsed time never becomes negative or NaN",()=>{
  assert.equal(elapsedHours("2026-07-08T10:00:00Z","2026-07-08T11:30:00Z"),1.5);
  for(const pair of [[undefined,"2026-07-08T10:00:00Z"],["2026-07-08T10:00:00Z",undefined],["2026-07-08T11:00:00Z","2026-07-08T10:00:00Z"],["x","2026-07-08T10:00:00Z"]] as const)assert.equal(elapsedHours(...pair),0);
});

test("median ignores values that are not finite",()=>{
  assert.equal(median([]),0);
  assert.equal(median([NaN,5,1,3]),3);
  assert.equal(median([4,1,3,2,Infinity]),2.5);
});

test("chart polyline keeps zero in the scale and survives a single point",()=>{
  assert.equal(chartPolyline([0,50,100],100,10),"0,10 50,5 100,0");
  assert.equal(chartPolyline([5],100,10),"0,0");
  assert.equal(chartPolyline([],100,10),"");
});
