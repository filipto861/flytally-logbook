import { test,expect } from "@playwright/test";
import { answerPilotFlying,ensureDetailsOpen,expectNoHorizontalOverflow,loginBrowserPilot } from "./browser-actions.mjs";
import { browserSqlScalar,runBrowserFlightFixtureCleanup,runBrowserSql } from "./browser-db.mjs";

// What a GPS track or the form suggests becomes a logbook value only after the pilot reviewed it.
const authenticatedBrowser=process.env.FLYTALLY_AUTH_BROWSER==="1";
const cleanup="DELETE FROM flight_tracks WHERE user_id=9001 AND flight_id IN (SELECT id FROM flights WHERE user_id=9001 AND date IN ('2026-07-08','2026-05-01')); DELETE FROM flights WHERE user_id=9001 AND date IN ('2026-07-08','2026-05-01');";

/** 10-second log of one flight, 10:05-10:45 UTC, with two minutes on the ground at each end. */
function track({timed=true,takeoff="2026-07-08T10:05:00Z",before=2}={}){
  const start=Date.parse(takeoff),end=start+40*60_000,points=[];let lat=50;
  for(let time=start-before*60_000;time<=end+120_000;time+=10_000){
    const airborne=time>=start&&time<end;
    points.push(`<trkpt lat="${lat.toFixed(6)}" lon="14.0"><ele>${airborne?700:250}</ele>${timed?`<time>${new Date(time).toISOString()}</time>`:""}</trkpt>`);
    if(airborne)lat+=0.0045;
  }
  return{name:timed?"flight.gpx":"route.gpx",mimeType:"application/gpx+xml",buffer:Buffer.from(`<gpx><trk><trkseg>${points.join("")}</trkseg></trk></gpx>`)};
}
const oversize={name:"large.gpx",mimeType:"application/gpx+xml",buffer:Buffer.alloc(5*1024*1024,32)};
const chosenFile=input=>input.evaluate(node=>node.files[0]?.name??"");

test("GPS import lets the pilot correct PF counts and asks to confirm estimated block times",async({page})=>{
  test.skip(!authenticatedBrowser,"GPS import values require the isolated browser database.");
  runBrowserFlightFixtureCleanup(cleanup);
  try{
    await loginBrowserPilot(page,"/flights/new");
    await page.getByRole("button",{name:"Import GPS track"}).click();
    const gps=page.locator("form.kml-wizard"),part=name=>gps.locator(`[name="part_0_${name}"]`),input=gps.locator('input[name="kml"]');
    await input.setInputFiles(track({timed:false}));
    await expect(gps.locator(".form-error")).toContainText("no usable times");
    await input.setInputFiles(track());
    await gps.locator('select[name="registration"]').selectOption("OK-E2E");
    await gps.locator('select[name="operationType"]').selectOption("SP");
    await gps.locator('select[name="engineType"]').selectOption("SE");
    await part("departure").fill("LKLT");
    await part("arrival").fill("LKPR");
    await part("starts").fill("2");
    await part("landingsDay").fill("2");
    await part("landingsNight").fill("0");
    await answerPilotFlying(gps,"yes","part_0_movementEvidenceRecorded");
    for(const [name,value] of [["takeoffsDay","3"],["takeoffsNight","0"],["approachesDay","3"],["approachesNight","0"]])await part(name).fill(value);
    await expect(gps.getByText("PF take-offs (3) cannot exceed the reviewed total of 2 landings.")).toBeVisible();
    await part("takeoffsDay").fill("1");

    // The third approach ended in a go-around. Only the estimate is still open, and choosing an unusable file does not lose the review.
    await expect(gps.getByRole("button",{name:"Save draft"})).toHaveCount(0);
    await input.setInputFiles(oversize);
    await expect(gps.locator(".form-error")).toContainText("up to 3.5 MB");
    expect(await chosenFile(input)).toBe("flight.gpx");
    await expect(part("takeoffsDay")).toHaveValue("1");
    await part("blockTimesConfirmed").check();
    await expectNoHorizontalOverflow(page);
    await gps.getByRole("button",{name:"Save draft"}).click();
    await expect(page).toHaveURL(/\/flights\/\d+\?tab=logbook(?:&saved=1)?$/,{timeout:15000});
    expect(browserSqlScalar("SELECT concat_ws('|',off_block,on_block,starts,landings_day,takeoffs_day,approaches_day) FROM flights WHERE user_id=9001 AND date='2026-07-08'")).toBe("10:00|10:50|2|2|1|3");
  }finally{runBrowserFlightFixtureCleanup(cleanup)}
});

test("A track of another date is attached only on request and supplies no values",async({page})=>{
  test.skip(!authenticatedBrowser,"Attaching a track requires the isolated browser database.");
  runBrowserFlightFixtureCleanup(cleanup);
  try{
    runBrowserSql("INSERT INTO flights(user_id,date,evidence,registration,aircraft_type,aircraft_class,regulatory_category,operation_type,engine_type,departure,arrival,role,pic_minutes,starts,landings_day,commander,task) VALUES(9001,'2026-05-01','EASA','OK-E2E','B23','SEP','AEROPLANE','SP','SE','','','PIC',0,1,1,'Browser Smoke Pilot','Local');");
    const id=browserSqlScalar("SELECT id FROM flights WHERE user_id=9001 AND date='2026-05-01'");
    await loginBrowserPilot(page,`/flights/${id}`);
    await page.goto(`/flights/${id}?tab=gps`);
    const manager=page.locator("details.track-manager"),input=manager.locator('input[name="kml"]'),save=manager.getByRole("button",{name:"Save track"});
    await ensureDetailsOpen(manager);
    expect((await save.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await input.setInputFiles(oversize);
    await expect(manager.getByRole("alert")).toContainText("up to 3.5 MB");
    await expect(save).toBeDisabled();
    await input.setInputFiles(track());
    await manager.locator('input[name="fillBlank"]').check();
    await save.click();
    await expect(manager.getByRole("alert")).toContainText("2026-07-08 10:05 UTC");
    expect(await chosenFile(input)).toBe("flight.gpx");
    await manager.locator('input[name="fillBlank"]').uncheck();
    await manager.locator('input[name="attachOtherDate"]').check();
    await save.click();
    await expect(manager.getByRole("status")).toContainText("Saved as a track only");
    expect(browserSqlScalar(`SELECT concat(off_block,takeoff,landing,on_block,departure,arrival)||'|'||(SELECT COUNT(*) FROM flight_tracks WHERE flight_id=${id}) FROM flights WHERE id=${id}`)).toBe("|1");
    await expectNoHorizontalOverflow(page);
  }finally{runBrowserFlightFixtureCleanup(cleanup)}
});

test("A new sailplane flight starts without a launch count",async({page})=>{
  test.skip(!authenticatedBrowser,"The sailplane form requires the isolated browser database.");
  const remove="DELETE FROM aircraft WHERE user_id=9001 AND registration='OK-GLD9';";
  runBrowserSql(remove+"INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,default_price_per_hour,active) VALUES(9001,'OK-GLD9','L-13','LET','L-13','GLIDER','SAILPLANE','EASA','PIC','',0,1);");
  try{
    await loginBrowserPilot(page,"/flights/new");
    const form=page.locator("#new-flight-manual-form"),launches=form.locator('input[name="launches"]'),open=form.getByLabel("Missing required fields");
    await form.locator('select[name="registration"]').selectOption("OK-GLD9");
    await expect(launches).toHaveValue("");
    await open.getByRole("button",{name:"Launches",exact:true}).click();
    await expect(launches).toBeFocused();
    await launches.fill("1");
    await expect(open.getByRole("button",{name:"Launches",exact:true})).toHaveCount(0);
  }finally{runBrowserSql(remove)}
});

test("GPS night time covers the flight, not a log that started long before Off-block",async({page})=>{
  test.skip(!authenticatedBrowser,"GPS night time requires the isolated browser database.");
  await loginBrowserPilot(page,"/flights/new");
  await page.getByRole("button",{name:"Import GPS track"}).click();
  const gps=page.locator("form.kml-wizard"),night=gps.locator('input[name="part_0_nightTime"]');
  await gps.locator('input[name="kml"]').setInputFiles(track({takeoff:"2026-01-08T20:05:00Z",before:90}));
  await gps.locator('select[name="registration"]').selectOption("OK-E2E");
  await expect(night).toHaveValue("0:50");
  await gps.locator('input[name="part_0_onBlock"]').fill("20:46");
  await expect(night).toHaveValue("0:46");
});

test("Certification asks for blank PF counts of a manual flight",async({page})=>{
  test.skip(!authenticatedBrowser,"The manual form requires the isolated browser database.");
  await loginBrowserPilot(page,"/flights/new");
  const form=page.locator("#new-flight-manual-form"),certify=form.getByRole("button",{name:"Save & certify flight"}),field=name=>form.locator(`input[name="${name}"]`);
  await form.locator('select[name="registration"]').selectOption("OK-E2E");
  await field("landingsDay").fill("0");
  await expect(form.getByLabel("Missing required fields").getByRole("button",{name:"Landings"})).toBeVisible();
  await field("landingsDay").fill("1");
  await expect(form.getByLabel("Missing required fields").getByRole("button",{name:"Landings"})).toHaveCount(0);
  await answerPilotFlying(form,"yes");
  await expect(certify).toBeEnabled();
  await ensureDetailsOpen(form.locator("details.movement-adjust"));
  await field("approachesDay").fill("");
  await expect(certify).toBeDisabled();
  await form.locator("details.movement-adjust > summary").click();
  await form.getByLabel("Missing required fields").getByRole("button",{name:"Take-offs & approaches"}).click();
  await expect(field("approachesDay")).toBeFocused();
  await field("approachesDay").fill("2");
  await expect(certify).toBeEnabled();
});

test("A request that is too large for the server keeps the import form, and elsewhere ends in a clear page",async({page})=>{
  test.skip(!authenticatedBrowser,"The import form requires the isolated browser database.");
  await loginBrowserPilot(page,"/flights/new");
  const count=browserSqlScalar("SELECT COUNT(*) FROM flights WHERE user_id=9001"),tracks=()=>browserSqlScalar("SELECT COUNT(*) FROM flight_tracks WHERE user_id=9001"),before=tracks();
  // Swap the file without a change event, so the check in the browser does not see it.
  const sendOversized=input=>input.evaluate(node=>{
    const files=new DataTransfer();files.items.add(new File([new Uint8Array(4.2*1024*1024)],"bypass.gpx"));node.files=files.files;
    node.form.noValidate=true;node.form.requestSubmit();
  });
  await page.getByRole("button",{name:"Import GPS track"}).click();
  const form=page.locator("form.kml-wizard");
  await sendOversized(form.locator('input[name="kml"]'));
  await expect(form.getByRole("alert")).toContainText("up to 3.5 MB",{timeout:15000});
  await expectNoHorizontalOverflow(page);
  expect(browserSqlScalar("SELECT COUNT(*) FROM flights WHERE user_id=9001")).toBe(count);

  // Attaching a track to a saved flight has nothing typed to keep, so it still ends in the clear page.
  await page.goto(`/flights/${browserSqlScalar("SELECT id FROM flights WHERE user_id=9001 AND flight_number='E2E001'")}`);
  await page.getByRole("tab",{name:/GPS/}).click();
  await sendOversized(page.locator('.track-manager input[name="kml"]'));
  await expect(page.getByRole("heading",{name:"This request was not completed"})).toBeVisible({timeout:15000});
  await expect(page.getByText("up to 3.5 MB")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button",{name:"Start again"}).click();
  await expect(page.getByRole("tab",{name:/GPS/})).toBeVisible();
  expect(tracks()).toBe(before);
});
