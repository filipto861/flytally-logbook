import { test,expect } from "@playwright/test";
import { answerPilotFlying,expectNoHorizontalOverflow,loginBrowserPilot } from "./browser-actions.mjs";
import { browserSqlScalar,runBrowserFlightFixtureCleanup } from "./browser-db.mjs";
import { openGpsTrackReview } from "./gps-actions.mjs";

// What a GPS log does not show is asked, not filled in.
const authenticatedBrowser=process.env.FLYTALLY_AUTH_BROWSER==="1";
const DATE="2026-07-09";
const cleanup=`DELETE FROM flight_tracks WHERE user_id=9001 AND flight_id IN (SELECT id FROM flights WHERE user_id=9001 AND date='${DATE}'); DELETE FROM flights WHERE user_id=9001 AND date='${DATE}';`;

/** A generated log: it starts in the cruise, loses coverage for 400 s just above its airfield, flies on and lands. */
const FROM_THE_AIR=[[600,150,900],[120,110,270],[400,0,270,"gap"],[100,110,600],[600,150,900],[120,110,250],[20,50,250],[120,0,250]];
function track({legs=FROM_THE_AIR,lat=50,lon=14}={}){
  const points=[];
  let time=Date.parse(`${DATE}T10:00:00Z`),along=0,altitude=legs[0][2];
  const record=()=>{const angle=along/.9;points.push(`<trkpt lat="${(lat+.9*Math.sin(angle)/111.2).toFixed(6)}" lon="${(lon+.9*(1-Math.cos(angle))/71.5).toFixed(6)}"><ele>${altitude.toFixed(1)}</ele><time>${new Date(time).toISOString()}</time></trkpt>`)};
  record();
  for(const [seconds,kmh,target,gap] of legs){const climb=(target-altitude)/seconds;for(let done=5;done<=seconds;done+=5){time+=5000;along+=kmh*5/3600;altitude+=climb*5;if(!gap||done===seconds)record()}}
  return{name:"generated.gpx",mimeType:"application/gpx+xml",buffer:Buffer.from(`<gpx><trk><trkseg>${points.join("")}</trkseg></trk></gpx>`)};
}

test("A log that starts in flight leaves the take-off to the pilot and asks about a hidden stop",async({page})=>{
  test.skip(!authenticatedBrowser,"GPS import requires the isolated browser database.");
  runBrowserFlightFixtureCleanup(cleanup);
  try{
    await loginBrowserPilot(page,"/flights/new");
    await page.getByRole("button",{name:"Import GPS track"}).click();
    const gps=page.locator("form.kml-wizard"),part=name=>gps.locator(`[name="part_0_${name}"]`),summary=gps.getByRole("region",{name:"GPS import review"});
    await gps.locator('input[name="kml"]').setInputFiles(track());
    await gps.locator('select[name="registration"]').selectOption("OK-E2E");
    await gps.locator('select[name="operationType"]').selectOption("SP");
    await gps.locator('select[name="engineType"]').selectOption("SE");

    await expect(gps.locator('[data-time-unknown="takeoff"]')).toContainText("The track starts in flight");
    await expect(part("takeoff")).toHaveValue("");
    await expect(part("offBlock")).toHaveValue("");
    await expect(part("landing")).toHaveValue(/^10:\d\d$/);
    await expect(part("onBlock")).toHaveValue(/^10:\d\d$/);
    await expect(gps.locator('[data-time-unknown="landing"]')).toHaveCount(0);
    await openGpsTrackReview(gps);
    const markers=gps.locator(".import-event-strip");
    await expect(markers.getByRole("button",{name:/Possible/})).toBeVisible();
    await expect(markers.getByRole("button",{name:/Landing/})).toHaveCount(1);
    await expect(markers.getByRole("button",{name:/Takeoff/})).toHaveCount(0);

    // The question is not preselected and the landing is not counted before the answer.
    const question=gps.getByRole("group",{name:/Possible landing at 10:\d\d UTC: did you land\?/}),answer=name=>question.getByRole("radio",{name});
    await expect(question).toContainText("long enough for a landing");
    await expect(answer("Yes")).not.toBeChecked();
    await expect(answer("No")).not.toBeChecked();
    await expect(part("starts")).toHaveValue("1");
    for(const option of await question.locator("label").all())expect((await option.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await part("departure").fill("LKLT");
    await part("arrival").fill("LKPR");
    await part("blockTimesConfirmed").check();
    await answerPilotFlying(gps,"no","part_0_movementEvidenceRecorded");
    await expect(gps.getByRole("button",{name:"Save draft"})).toHaveCount(0);
    await summary.getByRole("button",{name:/possible landing \(Yes \/ No\)/}).click();
    await expect(answer("Yes")).toBeFocused();

    await answer("No").check();
    await expect(part("starts")).toHaveValue("1");
    await expect(part("landingsDay")).toHaveValue("1");
    await answer("Yes").check();
    await expect(part("starts")).toHaveValue("2");
    await expect(part("landingsDay")).toHaveValue("");
    await part("landingsDay").fill("2");
    await part("landingsNight").fill("0");

    await summary.getByRole("button",{name:/Takeoff time is not in the track/}).click();
    await expect(part("takeoff")).toBeFocused();
    await part("takeoff").fill("09:41");
    await part("offBlock").fill("09:33");
    await expect(summary.getByRole("button",{name:/Takeoff time/})).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await gps.getByRole("button",{name:"Save draft"}).click();
    await expect(page).toHaveURL(/\/flights\/\d+\?tab=logbook(?:&saved=1)?$/,{timeout:15000});
    expect(browserSqlScalar(`SELECT concat_ws('|',off_block,takeoff,starts,landings_day) FROM flights WHERE user_id=9001 AND date='${DATE}'`)).toBe("09:33|09:41|2|2");
  }finally{runBrowserFlightFixtureCleanup(cleanup)}
});

const lookup=request=>request.method()==="POST"&&(request.postData()??"").includes("airfieldPoints");
async function openImport(page,file=track()){
  await loginBrowserPilot(page,"/flights/new");
  await page.getByRole("button",{name:"Import GPS track"}).click();
  const gps=page.locator("form.kml-wizard");
  await gps.locator('input[name="kml"]').setInputFiles(file);
  await gps.locator('select[name="registration"]').selectOption("OK-E2E");
  await gps.locator('select[name="operationType"]').selectOption("SP");
  await gps.locator('select[name="engineType"]').selectOption("SE");
  return{gps,part:name=>gps.locator(`[name="part_0_${name}"]`)};
}

test("An import cannot be saved while the airfields are looked up, and says when that failed",async({page})=>{
  test.skip(!authenticatedBrowser,"GPS import requires the isolated browser database.");
  let fail=()=>{};const held=new Promise(resolve=>{fail=resolve});
  await page.route("**/flights/new**",async route=>{if(!lookup(route.request()))return route.fallback();await held;await route.abort()});
  const{gps,part}=await openImport(page),summary=gps.getByRole("region",{name:"GPS import review"});
  // Everything the pilot can fill in is there, with a typed total that settles every question.
  await part("departure").fill("LKLT");await part("arrival").fill("LKPR");
  for(const[name,value] of [["offBlock","09:33"],["takeoff","09:41"],["starts","2"],["landingsDay","2"],["landingsNight","0"]])await part(name).fill(value);
  await part("blockTimesConfirmed").check();
  await answerPilotFlying(gps,"no","part_0_movementEvidenceRecorded");
  await expect(summary.getByRole("button",{name:/checking the airfields/})).toBeVisible();
  await expect(gps.getByRole("button",{name:"Save draft"})).toHaveCount(0);

  fail();
  await expect(gps.locator("[data-airfields-unchecked]")).toContainText("could not be checked against airfields");
  await expect(gps.getByText(/Airport detection unavailable\./)).toBeVisible();
  await expect(summary.getByRole("button",{name:/checking the airfields/})).toHaveCount(0);
  await expect(gps.getByRole("button",{name:"Save draft"})).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("After a failed lookup the possible landing is asked before the import can be saved",async({page})=>{
  test.skip(!authenticatedBrowser,"GPS import requires the isolated browser database.");
  await page.route("**/flights/new**",route=>lookup(route.request())?route.abort():route.fallback());
  const{gps}=await openImport(page);
  await expect(gps.locator("[data-airfields-unchecked]")).toBeVisible();
  await expect(gps.locator('[data-possible-landing="unanswered"]')).toHaveCount(1);
  await expect(gps.getByRole("button",{name:"Save draft"})).toHaveCount(0);
});

test("A restored entry does not turn a suggested landing total into a typed one",async({page})=>{
  test.skip(!authenticatedBrowser,"GPS import requires the isolated browser database.");
  let{gps,part}=await openImport(page);
  await gps.locator('[data-possible-landing="unanswered"]').getByRole("radio",{name:"Yes"}).check();
  await expect(part("starts")).toHaveValue("2");
  await expect(part("departure")).toHaveValue("");
  await expect(gps.locator('[data-airport-unknown="departure"]')).toContainText("starts in flight");
  await part("takeoff").fill("09:41");
  await expect.poll(()=>page.evaluate(()=>Object.keys(localStorage).filter(key=>key.includes("draft")).length)).toBeGreaterThan(0);
  await page.reload();
  gps=page.locator("form.kml-wizard");part=name=>gps.locator(`[name="part_0_${name}"]`);
  if(!await gps.isVisible())await page.getByRole("button",{name:"Import GPS track"}).click();
  await gps.locator('input[name="kml"]').setInputFiles(track());
  await gps.getByRole("button",{name:"Restore unsaved entry"}).click();
  await expect(gps.getByText("Your entry was restored.")).toBeVisible();
  await expect(part("starts")).toHaveValue("2");
  await expect(part("takeoff")).toHaveValue("09:41");
  const entered=(await part("entered").inputValue()).split(",");
  expect(entered).toContain("takeoff");
  expect(entered).not.toContain("starts");
  // The answer still decides the total.
  await gps.locator("[data-possible-landing]").getByRole("radio",{name:"No"}).check();
  await expect(part("starts")).toHaveValue("1");
});

test("A landing total typed in an entry of the previous version stays the pilot's",async({page})=>{
  test.skip(!authenticatedBrowser,"GPS import requires the isolated browser database.");
  let{gps,part}=await openImport(page);
  await expect(gps.locator('[data-possible-landing="unanswered"]')).toHaveCount(1);
  await part("starts").fill("5");
  const kept=()=>page.evaluate(()=>Object.values(localStorage).find(value=>value.includes('"edited"'))??"");
  await expect.poll(kept).toContain('"starts"');
  // That version kept what was typed, but not the list for each flight.
  await page.evaluate(()=>{for(const[key,value] of Object.entries(localStorage))if(value.includes('"edited"')){const draft=JSON.parse(value);delete draft.extra.edited;localStorage.setItem(key,JSON.stringify(draft))}});
  const old=await kept();expect(old).toBe("");
  await page.reload();
  gps=page.locator("form.kml-wizard");part=name=>gps.locator(`[name="part_0_${name}"]`);
  if(!await gps.isVisible())await page.getByRole("button",{name:"Import GPS track"}).click();
  await gps.locator('input[name="kml"]').setInputFiles(track());
  await gps.getByRole("button",{name:"Restore unsaved entry"}).click();
  await expect(gps.getByText("Your entry was restored.")).toBeVisible();
  await expect(part("starts")).toHaveValue("5");
  expect((await part("entered").inputValue()).split(",")).toEqual(["starts"]);
  await expect(gps.locator('[data-possible-landing="unanswered"]')).toHaveCount(0);
});

test("A gap at the take-off leaves the time blank and keeps the airport where the aircraft stood",async({page})=>{
  test.skip(!authenticatedBrowser,"GPS import requires the isolated browser database.");
  const GROUND=277,legs=[[120,0,GROUND],[400,100,900,"gap"],[600,150,900],[120,110,GROUND],[20,50,GROUND],[120,0,GROUND]];
  const{gps,part}=await openImport(page,track({legs,lat:50.1314,lon:14.5256}));
  await expect(gps.locator('[data-time-unknown="takeoff"]')).toContainText("has a gap at the take-off");
  await expect(part("takeoff")).toHaveValue("");
  await expect(part("departure")).toHaveValue("LKLT");
  await expect(part("arrival")).toHaveValue("LKLT");
  await expect(gps.locator("[data-airport-unknown]")).toHaveCount(0);
});
