import {test,expect} from "@playwright/test";
import {expectNoHorizontalOverflow,loginBrowserPilot} from "./browser-actions.mjs";
import {runBrowserSql} from "./browser-db.mjs";

const authenticated=process.env.FLYTALLY_AUTH_BROWSER==="1"&&process.env.FLYTALLY_LOCAL_POSTGRES==="1";
const NOTE="Crosswind circuits, one go-around after a gust on short final. ".repeat(10).trim();
const clear="DELETE FROM flights WHERE user_id=9001 AND id BETWEEN 9971 AND 9974 AND certified_at IS NULL;";

test.beforeEach(async()=>{
  test.skip(!authenticated,"Requires the isolated localhost browser fixture.");
  runBrowserSql(`${clear}
    INSERT INTO flights(id,user_id,date,evidence,registration,aircraft_type,aircraft_model,aircraft_class,regulatory_category,operation_type,engine_type,departure,arrival,off_block,takeoff,landing,on_block,role,starts,landings_day,commander,note) VALUES
    (9971,9001,'2027-03-01','EASA','OK-E2E','B23','Bristell B23','SEP','AEROPLANE','SP','SE','LKLT','LKPR','10:00','10:05','10:55','11:00','PIC',1,1,'Browser Smoke Pilot','${NOTE}'),
    (9972,9001,'2027-03-01','EASA','OK-E2E','B23','Bristell B23','SEP','AEROPLANE','SP','SE','LKPR','LKLT','10:30','10:35','11:25','11:30','PIC',1,1,'Browser Smoke Pilot',''),
    (9973,9001,'2027-03-02','EASA','OK-E2E','B23','Bristell B23','SEP','AEROPLANE','SP','SE','LKPR','LKLT','08:00','08:05','08:55','09:00','PAX',1,1,'','');`);
});
test.afterEach(()=>{if(authenticated)runBrowserSql(clear)});

test("list totals leave out passenger records and say so",async({page})=>{
  await loginBrowserPilot(page,"/flights");
  await page.goto("/flights?from=2027-03-01&to=2027-03-02");
  await expect(page.locator(".flight-results-heading h2")).toHaveText("3 records");
  await expect(page.locator(".flight-summary > div").first()).toContainText("2");
  await expect(page.locator(".flight-summary")).toContainText("2:00");
  await expect(page.locator("[data-auxiliary-records]")).toContainText("1 Safety Pilot, passenger or observer record (1:00) is listed but not counted");
  await expectNoHorizontalOverflow(page);
});

test("an overlapping flight is named while editing and after saving, and saving is not blocked",async({page})=>{
  await loginBrowserPilot(page,"/flights/9972");
  const saved=page.locator("[data-flight-overlap]");
  await expect(saved.getByRole("link")).toHaveAttribute("href","/flights/9971");
  await expect(saved).toContainText("10:00–11:00 UTC");
  await page.goto("/flights/9971?tab=logbook");
  const check=page.locator(".flight-form [data-flight-overlap]");
  await expect(check).toContainText("LKPR → LKLT");
  expect((await check.getByRole("link").boundingBox()).height).toBeGreaterThanOrEqual(44);
  await page.getByLabel("On-block").fill("10:30");
  await page.getByLabel("Landing",{exact:true}).fill("10:25");
  await expect(check).toHaveCount(0);
  await page.getByLabel("On-block").fill("10:45");
  await expect(check).toBeVisible();
  await page.getByRole("button",{name:"Save changes"}).click();
  await expect(page).toHaveURL(/saved=1|\/flights\/9971/);
  await expect(saved.first()).toContainText("These times overlap another flight");
});

test("a flight of the day without any time is named while entering",async({page})=>{
  runBrowserSql(`INSERT INTO flights(id,user_id,date,evidence,registration,aircraft_type,aircraft_model,aircraft_class,regulatory_category,operation_type,engine_type,departure,arrival,role,starts,landings_day,commander) VALUES
    (9974,9001,'2027-03-05','EASA','OK-E2E','B23','Bristell B23','SEP','AEROPLANE','SP','SE','LKLT','LKPR','PIC',1,1,'Browser Smoke Pilot');`);
  await loginBrowserPilot(page,"/flights");
  await page.goto("/flights/9971?tab=logbook");
  await page.locator('.flight-form [name="date"]').fill("2027-03-05");
  const check=page.locator(".flight-form [data-flight-overlap]");
  await expect(check).toContainText("A flight in this aircraft on this date has no times recorded");
  await expect(check.getByRole("link")).toHaveAttribute("href","/flights/9974");
  await expectNoHorizontalOverflow(page);
});

test("printed rows show DRAFT outside any clipping and a date range is an extract",async({page})=>{
  await loginBrowserPilot(page,"/flights");
  await page.goto("/print?from=2027-03-01&to=2027-03-02");
  await page.emulateMedia({media:"print"});
  await expect(page.locator("h1").first()).toHaveText("PILOT LOGBOOK EXTRACT");
  await expect(page.locator("[data-print-coverage]").first()).toContainText("Not the complete logbook. Only records dated from 01/03/2027 to 02/03/2027");
  const markers=page.locator("[data-print-marker]");
  await expect(markers).toHaveCount(2);
  const clipped=await page.locator("[data-print-marker],[data-print-continued] td").evaluateAll(nodes=>nodes.filter(node=>{
    const box=node.getBoundingClientRect(),cell=node.closest("td").getBoundingClientRect();
    return box.height<1||box.bottom>cell.bottom+1||node.closest("td").scrollHeight>node.closest("td").clientHeight+1&&getComputedStyle(node.closest("td")).overflow==="hidden";
  }).length);
  expect(clipped).toBe(0);
  await expect(page.locator("[data-print-continued]")).toContainText(NOTE);
  await page.goto("/print");
  await expect(page.locator("h1").first()).toHaveText("PILOT LOGBOOK");
  await expect(page.locator("[data-print-coverage]").filter({hasText:"Not the complete logbook"})).toHaveCount(0);
});

test("printed records leave out the site footer",async({page})=>{
  await loginBrowserPilot(page,"/flights");
  for(const path of ["/print?from=2027-03-01&to=2027-03-02","/flights/9971/audit","/flights/9971/verification-report"]){
    await page.emulateMedia({media:"screen"});
    await page.goto(path);
    const footer=page.getByRole("link",{name:"Feedback"});
    await expect(footer,path).toBeVisible();
    await page.emulateMedia({media:"print"});
    await expect(footer,path).toBeHidden();
    await expect(page.getByRole("navigation",{name:"Legal"}),path).toBeHidden();
    await expect(page.getByText(/^FlyTally v\d/),path).toBeHidden();
    await expect(page.locator("main"),path).toContainText("OK-E2E");
  }
});
