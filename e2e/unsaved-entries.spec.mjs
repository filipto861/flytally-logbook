import { test,expect } from "@playwright/test";
import { ensureDetailsOpen,expectNoHorizontalOverflow,holdPost,loginBrowserPilot } from "./browser-actions.mjs";
import { browserSqlScalar,runBrowserFlightFixtureCleanup,runBrowserSql } from "./browser-db.mjs";
import { openGpsFlightContext } from "./gps-actions.mjs";

const PASSWORD=process.env.FLYTALLY_BROWSER_PASSWORD||"FlyTally-Browser-2026!";
const DATE="2026-11-0",LOST=/no confirmation that this was saved/,NOTE="Crosswind 12 kt, second circuit";
const flights=()=>browserSqlScalar("SELECT COUNT(*) FROM flights WHERE user_id=9001 AND departure='ZZUA'");
const stored=(column,id)=>browserSqlScalar(`SELECT ${column} FROM flights WHERE id=${id}`);
const addFlight=(day,rest="")=>browserSqlScalar(`INSERT INTO flights(user_id,date,evidence,registration,aircraft_type,aircraft_class,regulatory_category,departure,arrival,off_block,takeoff,landing,on_block,starts,landings_day,role,note) VALUES(9001,'${DATE}${day}','EASA','OK-E2E','B23','SEP','AEROPLANE','ZZUA','ZZUB','08:00','08:05','08:55','09:00',1,1,'PIC','${rest}') RETURNING id`);
const drafts=page=>page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith("flytally:draft:v1:")).length);
const offer=scope=>scope.locator("[data-draft-notice]");
const restore=async scope=>{await offer(scope).getByRole("button",{name:"Restore unsaved entry"}).click();await expect(offer(scope)).toContainText("Your entry was restored. It is not saved yet.",{timeout:10000});await expect(offer(scope)).toBeFocused()};
const failPosts=async(page,answer=route=>route.abort("internetdisconnected"))=>{const handler=route=>route.request().method()==="POST"?answer(route):route.continue();await page.route("**/*",handler);return()=>page.unroute("**/*",handler)};
const openAll=form=>form.locator("details").evaluateAll(items=>{for(const item of items)item.open=true});

test.skip(process.env.FLYTALLY_AUTH_BROWSER!=="1","Isolated authenticated browser fixture required.");
test.beforeEach(()=>runBrowserFlightFixtureCleanup("DELETE FROM flight_expenses WHERE user_id=9001 AND flight_id IN (SELECT id FROM flights WHERE departure='ZZUA');DELETE FROM flights WHERE user_id=9001 AND departure='ZZUA';"));

async function fillNewFlight(form){
  await form.locator('select[name="registration"]').selectOption("OK-E2E");
  await openAll(form);
  for(const [name,value] of [["date",`${DATE}1`],["departure","ZZUA"],["arrival","ZZUB"],["offBlock","10:00"],["takeoff","10:06"],["landing","10:50"],["onBlock","10:56"],["landingsDay","3"],["landingsNight","0"],["note",NOTE]])await form.locator(`[name="${name}"]`).fill(value);
  await form.locator('input[name="movementEvidenceRecorded"][value="yes"]').check();
  await ensureDetailsOpen(form.locator("details.movement-adjust"));
  await form.locator('input[name="takeoffsDay"]').fill("2");
  await form.getByRole("button",{name:/Add expense/}).click();
  await form.locator('input[name="expenseLabel"]').fill("Landing fee");await form.locator('input[name="expenseAmount"]').fill("12.50");
}
async function expectNewFlight(form){
  await openAll(form);
  for(const [name,value] of [["registration","OK-E2E"],["date",`${DATE}1`],["departure","ZZUA"],["arrival","ZZUB"],["offBlock","10:00"],["takeoff","10:06"],["landing","10:50"],["onBlock","10:56"],["landingsDay","3"],["note",NOTE],["takeoffsDay","2"],["expenseLabel","Landing fee"],["expenseAmount","12.50"]])await expect(form.locator(`[name="${name}"]`),name).toHaveValue(value);
  await expect(form.locator('input[name="movementEvidenceRecorded"][value="yes"]')).toBeChecked();
}

test("a new flight survives a lost connection and a reload, and is saved once",async({page})=>{
  await loginBrowserPilot(page,"/flights/new");
  const form=page.locator("#new-flight-manual-form"),save=form.getByRole("button",{name:"Save draft"});
  await fillNewFlight(form);
  const online=await failPosts(page);
  await save.click();
  await expect(form.getByRole("alert")).toContainText(LOST);await expect(form.getByRole("alert")).toBeFocused();
  await expectNewFlight(form);
  await online();
  page.on("dialog",dialog=>void dialog.accept());
  await page.reload();
  await expect(offer(form)).toContainText("OK-E2E · 2026-11-01 · ZZUA → ZZUB");
  await expect(form.locator('[name="departure"]')).toHaveValue("");
  for(const theme of ["light","dark"]){await page.evaluate(value=>{document.documentElement.dataset.theme=value},theme);await expectNoHorizontalOverflow(page)}
  for(const button of await offer(form).getByRole("button").all())expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await restore(form);await expectNewFlight(form);
  expect(flights()).toBe("0");
  await save.click();await expect(page).toHaveURL(/\/flights\/\d+/,{timeout:15000});
  expect(flights()).toBe("1");
  expect(browserSqlScalar("SELECT note||'|'||landings_day||'|'||takeoffs_day FROM flights WHERE departure='ZZUA'")).toBe(`${NOTE}|3|2`);
  await expect.poll(()=>drafts(page)).toBe(0);
});

test("a request that is too large keeps the form and the entry",async({page})=>{
  await loginBrowserPilot(page,"/flights/new");
  const form=page.locator("#new-flight-manual-form");await fillNewFlight(form);
  await failPosts(page,route=>route.fulfill({status:413,contentType:"text/plain",body:"Request Entity Too Large"}));
  await form.getByRole("button",{name:"Save draft"}).click();
  await expect(form.getByRole("alert")).toContainText("the request was too large");
  await expectNewFlight(form);expect(await drafts(page)).toBe(1);
});

test("a double tap sends one flight, and repeating a save whose answer was lost points to the saved flight",async({page})=>{
  await loginBrowserPilot(page,"/flights/new");
  const form=page.locator("#new-flight-manual-form"),save=form.getByRole("button",{name:"Save draft"});
  await fillNewFlight(form);
  let sent=0;
  const online=await failPosts(page,async route=>{sent+=1;await route.fetch({maxRedirects:0}).catch(()=>{});await route.abort("connectionreset")});
  await save.evaluate(button=>{button.click();button.click();button.form.requestSubmit(button)});
  await expect(form.getByRole("alert")).toContainText(LOST);
  expect(sent).toBe(1);expect(flights()).toBe("1");
  await online();await save.click();
  await expect(form.getByRole("alert")).toContainText("already in your logbook");
  expect(flights()).toBe("1");
  await expect(form.getByRole("link",{name:"Open the saved flight"})).toHaveAttribute("href",/^\/flights\/\d+$/);
});

test("an expired session returns to the same flight and offers the changes",async({page})=>{
  const id=addFlight(2);
  await loginBrowserPilot(page,`/flights/${id}`);
  await page.getByRole("tab",{name:/Logbook/}).click();
  const form=page.locator("form.flight-form");await openAll(form);
  await form.locator('[name="note"]').fill(NOTE);
  await page.context().clearCookies();
  await form.getByRole("button",{name:/Save/}).first().click();
  await expect(page).toHaveURL(/\/login\?ended=1&returnTo=/,{timeout:15000});
  await expect(page.getByText(/Your session ended/)).toBeVisible();
  expect(stored("note",id)).toBe("");
  await page.getByLabel("Email").fill("browser-auth@example.test");await page.getByLabel("Password").fill(PASSWORD);await page.getByRole("button",{name:"Sign in"}).click();
  await expect(page).toHaveURL(new RegExp(`/flights/${id}$`),{timeout:15000});
  await expect(offer(form)).toBeVisible();await expect(form.locator('[name="note"]')).toHaveValue("");
  await restore(form);await expect(form.locator('[name="note"]')).toHaveValue(NOTE);
  await form.getByRole("button",{name:/Save/}).first().click();
  await expect.poll(()=>stored("note",id),{timeout:15000}).toBe(NOTE);
  await expect.poll(()=>drafts(page)).toBe(0);
});

test("a tab that is behind cannot overwrite a newer save, and merges after a reload",async({page})=>{
  const id=addFlight(3),other=await page.context().newPage();
  await loginBrowserPilot(page,`/flights/${id}`);await other.goto(`/flights/${id}`);
  for(const tab of [page,other]){await tab.getByRole("tab",{name:/Logbook/}).click();await openAll(tab.locator("form.flight-form"))}
  const form=page.locator("form.flight-form");
  await form.locator('[name="note"]').fill("From the first tab");
  await other.locator('form.flight-form [name="note"]').fill("From the second tab");await other.locator('form.flight-form [name="landing"]').fill("08:50");
  await other.locator("form.flight-form").getByRole("button",{name:/Save/}).first().click();
  await expect.poll(()=>stored("note",id),{timeout:15000}).toBe("From the second tab");
  await form.getByRole("button",{name:/Save/}).first().click();
  await expect(form.getByRole("alert")).toContainText("This flight was changed after you opened it here");
  await expect(form.locator('[name="note"]')).toHaveValue("From the first tab");
  expect(stored("note||'|'||landing",id)).toBe("From the second tab|08:50");
  await form.getByRole("button",{name:/Reload/}).click();
  await expect(offer(form)).toContainText("The record changed after this entry was made");
  await restore(form);
  await expect(offer(form)).toContainText("From the first tab (saved now: From the second tab)");
  await expect(form.locator('[name="landing"]')).toHaveValue("08:50");
  await form.getByRole("button",{name:/Save/}).first().click();
  await expect.poll(()=>stored("note||'|'||landing",id),{timeout:15000}).toBe("From the first tab|08:50");
});

test("a GPS review comes back only after the same track is chosen again",async({page})=>{
  const track=day=>'<kml xmlns:gx="http://www.google.com/kml/ext/2.2"><gx:Track>'+[0,1,2,3,4,5].map(minute=>`<when>2026-11-${day}T16:0${minute}:00Z</when>`).join("")+[["14.10 50.10",300],["14.14 50.13",600],["14.20 50.18",650],["14.24 50.21",600],["14.28 50.24",500],["14.30 50.26",300]].map(([place,height])=>`<gx:coord>${place} ${height}</gx:coord>`).join("")+"</gx:Track></kml>";
  const file=(name,day="05")=>({name,mimeType:"application/vnd.google-earth.kml+xml",buffer:Buffer.from(track(day))});
  page.on("dialog",dialog=>void dialog.accept());
  await loginBrowserPilot(page,"/flights/new");
  await page.getByRole("button",{name:"Import GPS track"}).click();
  const form=page.locator("form.kml-wizard"),source=form.locator('input[name="kml"]');
  await source.setInputFiles(file("evening.kml"));
  await openGpsFlightContext(form);await form.locator('select[name="registration"]').selectOption("OK-E2E");
  await form.locator('[name="part_0_departure"]').fill("ZZUA");await form.locator('[name="part_0_offBlock"]').fill("15:51");await form.locator('[name="part_0_note"]').fill(NOTE);
  await expect.poll(()=>drafts(page)).toBe(1);
  await page.reload();
  await expect(offer(form)).toContainText("Choose the track file evening.kml again first");
  await expect(offer(form).getByRole("button",{name:"Restore unsaved entry"})).toBeDisabled();
  await source.setInputFiles(file("evening.kml","20"));await expect(form.locator('[name="part_0_note"]')).toHaveValue("");
  await expect(offer(form).getByRole("button",{name:"Restore unsaved entry"})).toBeDisabled();
  await expect(offer(form)).toContainText("This evening.kml is a different recording than the one you reviewed");
  await source.setInputFiles(file("evening.kml"));
  await restore(form);
  for(const [name,value] of [["registration","OK-E2E"],["part_0_departure","ZZUA"],["part_0_offBlock","15:51"],["part_0_note",NOTE]])await expect(form.locator(`[name="${name}"]`),name).toHaveValue(value);
});

test("aircraft: closing the dialog keeps the entry, and an older tab is refused",async({page})=>{
  await loginBrowserPilot(page,"/database");
  const card=page.locator(".aircraft-card").filter({has:page.getByText("OK-E2E",{exact:true})}),dialog=page.getByRole("dialog"),form=dialog.locator(".aircraft-profile-editor form").first();
  await card.getByRole("button",{name:"Manage aircraft"}).click();await openAll(form);
  await form.locator('[name="note"]').fill(NOTE);await dialog.getByRole("button",{name:"Close aircraft dialog"}).click();
  await card.getByRole("button",{name:"Manage aircraft"}).click();
  await expect(offer(form)).toBeVisible();await restore(form);await openAll(form);await expect(form.locator('[name="note"]')).toHaveValue(NOTE);
  runBrowserSql("UPDATE aircraft SET icao_type='BR23' WHERE user_id=9001 AND registration='OK-E2E'");
  await form.getByRole("button",{name:"Save profile"}).click();
  await expect(form.getByRole("alert")).toContainText("was changed after you opened it here");await expect(form.locator('[name="note"]')).toHaveValue(NOTE);
  expect(browserSqlScalar("SELECT icao_type||'|'||COALESCE(note,'') FROM aircraft WHERE user_id=9001 AND registration='OK-E2E'")).toBe("BR23|");
  await form.getByRole("button",{name:/Reload/}).click();
  await expect(offer(form)).toBeVisible();await restore(form);
  await form.getByRole("button",{name:"Save profile"}).click();await expect(form.getByRole("status").last()).toContainText("Aircraft profile saved.");
  expect(browserSqlScalar("SELECT icao_type||'|'||note FROM aircraft WHERE user_id=9001 AND registration='OK-E2E'")).toBe(`BR23|${NOTE}`);
  runBrowserSql("UPDATE aircraft SET icao_type='',note='' WHERE user_id=9001 AND registration='OK-E2E'");
});

test("settings and a new licence keep their fields after a refused and a failed save",async({page})=>{
  await loginBrowserPilot(page,"/profile");
  const settings=page.locator("form.account-settings-form"),name=browserSqlScalar("SELECT display_name FROM users WHERE id=9001");
  await settings.locator('[name="home_airport"]').fill("ZZUA");await settings.locator('[name="timezone"]').fill("+02:00");
  await settings.getByRole("button",{name:/Save/}).click();
  await expect(settings.getByRole("alert")).toContainText("Enter a valid named time zone");
  await expect(settings.locator('[name="home_airport"]')).toHaveValue("ZZUA");
  await settings.locator('[name="timezone"]').fill("Europe/Prague");await settings.getByRole("button",{name:/Save/}).click();
  await expect(settings.getByText("Settings saved.")).toBeVisible();await expect(settings.locator('[name="home_airport"]')).toHaveValue("ZZUA");
  // Its own second save is not a conflict.
  await settings.locator('[name="home_airport"]').fill("LKPR");
  // What is typed while a save is running stays in the form and is still unsaved.
  const gate=await holdPost(page,"**/profile*");
  await settings.getByRole("button",{name:/Save/}).click();await expect.poll(()=>gate.count()).toBe(1);
  await settings.locator('[name="home_airport"]').fill("LKLT");gate.release();
  await expect(settings.getByText("Settings saved.")).toBeVisible();await gate.cleanup();
  await expect(settings.locator('[name="home_airport"]')).toHaveValue("LKLT");expect(await drafts(page)).toBe(1);
  await settings.getByRole("button",{name:/Save/}).click();
  await expect.poll(()=>browserSqlScalar("SELECT home_airport FROM user_settings WHERE user_id=9001")).toBe("LKLT");
  expect(browserSqlScalar("SELECT display_name FROM users WHERE id=9001")).toBe(name);

  await page.goto("/credentials?view=licences");
  const licence=page.locator("details.credential-create").filter({has:page.getByText("Add licence",{exact:true})}).filter({has:page.locator('[name="holder_address"]')}).locator("form");
  await licence.evaluate(form=>{for(let item=form.closest("details");item;item=item.parentElement?.closest("details"))item.open=true});
  await licence.locator('[name="licence_number"]').fill("CZ-TEST-1");
  const online=await failPosts(page);await licence.evaluate(form=>{form.noValidate=true;form.requestSubmit()});
  await expect(licence.getByRole("alert")).toContainText(LOST);await expect(licence.locator('[name="licence_number"]')).toHaveValue("CZ-TEST-1");
  await online();await page.reload();
  await expect(offer(licence)).toBeVisible();await restore(licence);await expect(licence.locator('[name="licence_number"]')).toHaveValue("CZ-TEST-1");
});

test("switching the way of entry and closing a dialog keep what was typed",async({page})=>{
  page.on("dialog",dialog=>void dialog.accept());
  await loginBrowserPilot(page,"/flights/new");
  const form=page.locator("#new-flight-manual-form"),dialog=page.getByRole("dialog");
  await form.locator('[name="departure"]').fill("ZZUA");
  await page.getByRole("button",{name:"Add aircraft",exact:true}).click();
  await dialog.locator('[name="registration"]').fill("OK-ZZU");await page.keyboard.press("Escape");await expect(dialog).toHaveCount(0);
  await page.getByRole("button",{name:"Add aircraft",exact:true}).click();
  await restore(dialog);await expect(dialog.locator('[name="registration"]')).toHaveValue("OK-ZZU");await page.keyboard.press("Escape");
  await expect(form.locator('[name="departure"]')).toHaveValue("ZZUA");
  await page.getByRole("button",{name:"Import GPS track"}).click();await page.getByRole("button",{name:"Manual entry"}).click();
  if(await form.locator('[name="departure"]').inputValue()!=="ZZUA"){await restore(form);await expect(form.locator('[name="departure"]')).toHaveValue("ZZUA")}
});

test("the expenses and the correction of a certified flight keep a failed entry, and one revision is opened",async({page})=>{
  const id=addFlight(4);
  runBrowserSql(`UPDATE flights SET certified_at=NOW(),certified_by_user_id=9001,certification_hash='synthetic',locked_at=NOW() WHERE id=${id}`);
  await loginBrowserPilot(page,`/flights/${id}`);
  const costs=page.locator("form.expense-standalone-form");
  await costs.evaluate(form=>{for(let item=form.closest("details");item;item=item.parentElement?.closest("details"))item.open=true});
  await costs.getByRole("button",{name:/Add expense/}).click();await costs.locator('[name="expenseLabel"]').fill("Handling");await costs.locator('[name="expenseAmount"]').fill("20");await costs.locator('[name="expenseCurrency"]').selectOption("EUR");
  let online=await failPosts(page);await costs.getByRole("button",{name:/Save/}).click();
  await expect(costs.getByRole("alert")).toContainText(LOST);await expect(costs.locator('[name="expenseLabel"]')).toHaveValue("Handling");
  await online();await page.reload();await restore(costs);
  await expect(costs.locator('[name="expenseLabel"]')).toHaveValue("Handling");await expect(costs.locator('[name="expenseAmount"]')).toHaveValue("20");await expect(costs.locator('[name="expenseCurrency"]')).toHaveValue("EUR");
  await costs.getByRole("button",{name:/Save/}).click();await expect(costs.getByText("Expenses saved.")).toBeVisible();

  const correction=page.locator("form").filter({has:page.locator('input[name="recordRevision"]')});
  await correction.evaluate(form=>{for(let item=form.closest("details");item;item=item.parentElement?.closest("details"))item.open=true});
  await correction.locator('[name="reason"]').fill("Wrong arrival recorded");
  online=await failPosts(page,async route=>{await route.fetch({maxRedirects:0}).catch(()=>{});await route.abort("connectionreset")});
  await correction.getByRole("button",{name:/Open correction/}).click();
  await expect(correction.getByRole("alert")).toContainText(LOST);await expect(correction.locator('[name="reason"]')).toHaveValue("Wrong arrival recorded");
  expect(stored("record_revision",id)).toBe("2");
  await online();await correction.getByRole("button",{name:/Open correction/}).click();
  await expect(correction.getByRole("alert")).toContainText("was changed after you opened it here");
  expect(stored("record_revision",id)).toBe("2");expect(browserSqlScalar(`SELECT COUNT(*) FROM flight_certified_revisions WHERE flight_id=${id}`)).toBe("1");
  runBrowserFlightFixtureCleanup(`ALTER TABLE flight_certified_revisions DISABLE TRIGGER USER;DELETE FROM flight_certified_revisions WHERE flight_id=${id};ALTER TABLE flight_certified_revisions ENABLE TRIGGER USER;`);
});

test("signing out deletes unsaved entries, and nobody else is offered them",async({page})=>{
  await loginBrowserPilot(page,"/flights/new");
  await fillNewFlight(page.locator("#new-flight-manual-form"));await expect.poll(()=>drafts(page)).toBe(1);
  // A session that ends without signing out leaves the entry; another pilot's sign-in removes it.
  await page.context().clearCookies();
  page.on("dialog",dialog=>void dialog.accept());
  await page.goto("/login?returnTo=%2Fflights%2Fnew");
  await page.getByLabel("Email").fill("browser-friend@example.test");await page.getByLabel("Password").fill(PASSWORD);await page.getByRole("button",{name:"Sign in"}).click();
  await expect(page).toHaveURL(/\/flights\/new/,{timeout:15000});
  await expect.poll(()=>drafts(page)).toBe(0);await expect(page.locator("[data-draft-notice]")).toHaveCount(0);
  await page.locator('#new-flight-manual-form [name="departure"]').fill("ZZUA");await expect.poll(()=>drafts(page)).toBe(1);
  const button=page.locator("form.desktop-signout button, form.mobile-only-signout button");
  await button.first().evaluate(node=>node.click());
  await expect(page).toHaveURL(/\/login\?signedOut=1/,{timeout:15000});
  await expect.poll(()=>page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith("flytally:draft")).length)).toBe(0);
});

/** Two tabs of one flight. `mine` stays behind, `theirs` is saved first; then mine is refused, reloaded and restored. */
async function overlap(page,id,mine,theirs){
  const other=await page.context().newPage();
  await loginBrowserPilot(page,`/flights/${id}`);await other.goto(`/flights/${id}`);
  for(const tab of [page,other]){await tab.getByRole("tab",{name:/Logbook/}).click();await openAll(tab.locator("form.flight-form"))}
  const form=page.locator("form.flight-form"),second=other.locator("form.flight-form"),version=stored("xmin::text",id);
  await mine(form);await theirs(second);
  await second.getByRole("button",{name:/Save/}).first().click();await expect.poll(()=>stored("xmin::text",id),{timeout:15000}).not.toBe(version);
  await form.getByRole("button",{name:/Save/}).first().click();
  await expect(form.getByRole("alert")).toContainText("This flight was changed after you opened it here");
  await form.getByRole("button",{name:/Reload/}).click();await restore(form);await openAll(form);
  return form;
}
const saveAgain=async(form,id)=>{const version=stored("xmin::text",id);await form.getByRole("button",{name:/Save/}).first().click();await expect.poll(()=>stored("xmin::text",id),{timeout:15000}).not.toBe(version)};

test("landings and pilot-flying counts of two versions are never mixed",async({page})=>{
  const id=addFlight(5);
  const form=await overlap(page,id,async mine=>{await mine.locator('input[name="movementEvidenceRecorded"][value="yes"]').check();await mine.locator('[name="note"]').fill(NOTE)},theirs=>theirs.locator('[name="landingsDay"]').fill("5"));
  await expect(offer(form)).toContainText("These values belong together and the record changed");
  await expect(offer(form)).toContainText(/Landings and pilot flying\..*Yours:.*Yes.*Saved now:.*5/s);
  await expect(offer(form)).not.toContainText(/movementEvidence|landingsDay|takeoffsDay/);
  await expect(form.locator('[name="landingsDay"]')).toHaveValue("5");await expect(form.locator('input[name="movementEvidenceRecorded"][value="yes"]')).not.toBeChecked();
  await expect(form.locator('[name="note"]')).toHaveValue(NOTE);
  await saveAgain(form,id);
  expect(stored("landings_day||'|'||COALESCE(movement_evidence_recorded,FALSE)||'|'||COALESCE(takeoffs_day,0)||'|'||COALESCE(approaches_day,0)||'|'||note",id)).toBe(`5|false|0|0|${NOTE}`);
});

test("a billing change made elsewhere is not reverted by an aircraft change",async({page})=>{
  const id=addFlight(6);
  const form=await overlap(page,id,mine=>mine.locator('select[name="registration"]').selectOption("OK-TMG1"),theirs=>theirs.locator('[name="billingBasis"]').selectOption("AIR"));
  await expect(form.locator('select[name="registration"]')).toHaveValue("OK-TMG1");await expect(form.locator('[name="billingBasis"]')).toHaveValue("AIR");
  // The form derived the class from the aircraft, so it is named as a difference too.
  await expect(offer(form)).toContainText(/now differs from the saved record.*OK-TMG1.*saved now:/s);await expect(offer(form)).toContainText(/Aircraft class: TMG/);
  await saveAgain(form,id);
  expect(stored("registration||'|'||billing_basis",id)).toBe("OK-TMG1|AIR");
});

test("a flight that changed after it was opened is not certified",async({page})=>{
  const id=addFlight(7);runBrowserSql(`UPDATE flights SET commander='SELF',pic_minutes=60,operation_type='SP',engine_type='SE',aircraft_make='BRM Aero',aircraft_model='Bristell B23',movement_evidence_recorded=TRUE,takeoffs_day=1,approaches_day=1 WHERE id=${id}`);
  await loginBrowserPilot(page,`/flights/${id}`);
  const certify=page.locator("form").filter({has:page.locator('input[name="confirm"][value="certify"]')});
  runBrowserSql(`UPDATE flights SET note='changed elsewhere' WHERE id=${id}`);
  await certify.getByRole("button",{name:/Certify/}).click();
  await expect(certify.getByRole("alert")).toHaveText("This flight changed since you opened it. Review it again before certifying.");
  expect(stored("certified_at IS NULL",id)).toBe("t");
  await certify.getByRole("button",{name:"Reload the record"}).click();
  await expect(certify.getByRole("alert")).toHaveCount(0);await certify.getByRole("button",{name:/Certify/}).click();
  await expect.poll(()=>stored("certified_at IS NOT NULL",id),{timeout:15000}).toBe("t");
});

test("an entry whose flight is gone is listed and can be discarded",async({page})=>{
  const id=addFlight(8);await loginBrowserPilot(page,`/flights/${id}`);
  await page.getByRole("tab",{name:/Logbook/}).click();const form=page.locator("form.flight-form");await openAll(form);
  await form.locator('[name="note"]').fill(NOTE);await expect.poll(()=>drafts(page)).toBe(1);
  runBrowserSql(`DELETE FROM flights WHERE id=${id}`);page.on("dialog",dialog=>void dialog.accept());
  await page.goto("/flights");
  const list=page.locator("[data-kept-entries]");await expect(list).toContainText("Changes to a flight");
  await expectNoHorizontalOverflow(page);
  await list.getByRole("button",{name:/^Discard/}).click();await expect(list).toHaveCount(0);expect(await drafts(page)).toBe(0);
});
