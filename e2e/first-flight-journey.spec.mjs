import { createHash } from "node:crypto";
import { test,expect } from "@playwright/test";
import { answerPilotFlying,expectNoHorizontalOverflow,loginBrowserPilot } from "./browser-actions.mjs";
import { browserSqlScalar,runBrowserFlightFixtureCleanup,runBrowserSql } from "./browser-db.mjs";

const PILOT=9050,EMAIL="first-flight@example.test",INVITE="first-flight-journey-invitation",INVITED="invited-pilot@example.test";

function removePilots(){
  runBrowserFlightFixtureCleanup(`DELETE FROM flights WHERE user_id=${PILOT};`);
  runBrowserSql(`
    DELETE FROM auth_invites WHERE email='${INVITED}';
    DELETE FROM pilot_licences WHERE user_id=${PILOT};
    DELETE FROM user_expiries WHERE user_id=${PILOT};
    DELETE FROM aircraft WHERE user_id=${PILOT};
  `);
}
/** A pilot who has just joined: an account and nothing else. */
function newPilot(){
  removePilots();
  runBrowserSql(`
    INSERT INTO users(id,email,display_name,role,active,email_verified_at) VALUES(${PILOT},'${EMAIL}','First Flight Pilot','user',1,NOW()) ON CONFLICT(id) DO NOTHING;
    INSERT INTO user_credentials(user_id,password_hash) SELECT ${PILOT},password_hash FROM user_credentials WHERE user_id=9001 ON CONFLICT(user_id) DO NOTHING;
    INSERT INTO user_settings(user_id,timezone,currency,default_role,preferences_json) VALUES(${PILOT},'Europe/Prague','CZK','PIC','{}'::jsonb)
    ON CONFLICT(user_id) DO UPDATE SET preferences_json='{}'::jsonb;
  `);
}
const addAircraft=(operation="NULL")=>runBrowserSql(`INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,default_operation_type,billing_basis,default_price_per_hour,active)
  VALUES(${PILOT},'OK-NEW1','B23','BRM Aero','Bristell B23','SEP','AEROPLANE','EASA','PIC',${operation},'',0,1);`);
const checklist=page=>page.getByRole("region",{name:"Getting started"});
const doneSteps=page=>checklist(page).locator('li[data-done="true"]').evaluateAll(items=>items.map(item=>item.dataset.step));

test.describe("first flight of a new pilot",()=>{
  test.skip(process.env.FLYTALLY_AUTH_BROWSER!=="1","Requires the isolated browser database.");
  test.beforeEach(newPilot);
  test.afterAll(()=>{if(process.env.FLYTALLY_AUTH_BROWSER==="1")removePilots()});

  test("a refused invitation or sign-in keeps the name and the email, never a password",async({page})=>{
    const hash=createHash("sha256").update(INVITE).digest("base64url");
    runBrowserSql(`INSERT INTO auth_invites(email,token_hash,expires_at,created_by_user_id) VALUES('${INVITED}','${hash}',NOW()+INTERVAL '1 day',9001);`);
    await page.goto(`/join?token=${INVITE}`);
    // The browser suite has no Google configuration, so the page offers only the password form.
    await expect(page.getByRole("button",{name:"Create account"})).toBeVisible();
    await expect(page.locator("main")).not.toContainText(/google|or create a password/i);
    const name=page.getByLabel("Name"),password=page.locator('input[name="password"]'),confirm=page.locator('input[name="confirm"]');
    await name.fill("Jana Nová");
    await password.fill("First-Flight-2026");
    await confirm.fill("First-Flight-2027");
    await page.getByRole("button",{name:"Create account"}).click();
    await expect(page.locator(".form-error")).toBeVisible();
    await expect(name).toHaveValue("Jana Nová");
    await expect(password).toHaveValue("");
    await expect(confirm).toHaveValue("");

    await page.goto("/login");
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button",{name:"Sign in"}).click();
    await expect(page.locator(".form-error")).toHaveText("Invalid email or password.");
    await expect(page.getByLabel("Email")).toHaveValue(EMAIL);
    await expect(page.getByLabel("Password")).toHaveValue("");
    await page.getByLabel("Password").fill(process.env.FLYTALLY_BROWSER_PASSWORD||"FlyTally-Browser-2026!");
    await page.getByRole("button",{name:"Sign in"}).click();
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test("account settings do not offer Google sign-in while it is not configured",async({page})=>{
    await loginBrowserPilot(page,"/profile",EMAIL);
    await page.goto("/profile?view=account");
    await expect(page.getByRole("heading",{name:"Change password"})).toBeVisible();
    await expect(page.locator("main.u33-settings-workspace")).not.toContainText(/google/i);
    await expectNoHorizontalOverflow(page);
  });

  test("a helicopter pilot without a recorded type is led to the aircraft page",async({page})=>{
    runBrowserSql(`INSERT INTO pilot_licences(user_id,licence_type,licence_number,validity_mode,active) VALUES(${PILOT},'PPL(H)','CZ-H-1','unlimited',TRUE);`);
    await loginBrowserPilot(page,"/credentials",EMAIL);
    await page.goto("/credentials?view=recency");
    const item=page.getByRole("article").filter({hasText:"Helicopter type evidence"});
    await item.getByRole("link").click();
    await expect(page.getByRole("heading",{name:"Your aircraft"})).toBeVisible();
    await expect(page).toHaveURL(/\/database$/);
  });

  test("the dashboard leads from nothing to the first flight and licence, and then the list is gone",async({page})=>{
    test.setTimeout(90_000);
    await loginBrowserPilot(page,"/dashboard",EMAIL);
    await expect(checklist(page)).toContainText("0 of 3 done");
    for(const width of [360,390,820,1180,1440]){
      await page.setViewportSize({width,height:844});
      await expectNoHorizontalOverflow(page);
      for(const box of await checklist(page).getByRole("link").evaluateAll(links=>links.map(link=>link.getBoundingClientRect().height)))expect(box).toBeGreaterThanOrEqual(44);
    }

    await checklist(page).getByRole("link",{name:"Add aircraft"}).click();
    await expect(page).toHaveURL(/\/database$/);
    await expect(page.locator("details.add-aircraft-card")).toHaveAttribute("open","");

    // The first aircraft can also be added from the flight form, which then selects it.
    await page.goto("/dashboard");
    await checklist(page).getByRole("link",{name:"Log flight"}).click();
    await page.getByRole("button",{name:"Add first aircraft"}).click();
    const dialog=page.getByRole("dialog",{name:"Add aircraft"});
    await dialog.locator('input[name="registration"]').fill("OK-NEW1");
    await dialog.locator('select[name="evidence"]').selectOption("ULL");
    await dialog.locator('input[name="aircraft_model"]').fill("First model");
    await dialog.getByRole("button",{name:"Add aircraft",exact:true}).click();
    const form=page.locator("#new-flight-manual-form");
    await expect(form.locator('select[name="registration"]')).toHaveValue("OK-NEW1",{timeout:15_000});

    await page.goto("/dashboard");
    await expect(checklist(page)).toContainText("1 of 3 done");
    expect(await doneSteps(page)).toEqual(["aircraft"]);

    await checklist(page).getByRole("link",{name:"Log flight"}).click();
    await form.locator('select[name="registration"]').selectOption("OK-NEW1");
    await form.locator('input[name="date"]').fill("2026-10-05");
    await form.getByRole("button",{name:"Save draft"}).click();
    await expect(page).toHaveURL(/\/flights\/\d+/,{timeout:15_000});
    await page.goto("/dashboard");
    await expect(checklist(page)).toContainText("2 of 3 done");
    expect(await doneSteps(page)).toEqual(["aircraft","flight"]);

    await checklist(page).getByRole("link",{name:"Add licence"}).click();
    const create=page.locator("details.credential-create").filter({has:page.locator('input[name="licence_number"]')});
    await create.locator("summary").click();
    await create.locator('input[name="licence_type"]').fill("PPL(A)");
    await create.locator('input[name="licence_number"]').fill("TEST-FIRST-1");
    await create.getByRole("button",{name:/Add licence|Save licence/}).click();
    await expect.poll(()=>browserSqlScalar(`SELECT COUNT(*) FROM pilot_licences WHERE user_id=${PILOT} AND active`)).toBe("1");
    await page.goto("/dashboard");
    await expect(page.getByRole("heading",{name:"Flight overview."})).toBeVisible();
    await expect(checklist(page)).toHaveCount(0);
  });

  test("the aircraft page asks for the logbook and class of a new aircraft instead of choosing them",async({page})=>{
    await loginBrowserPilot(page,"/database",EMAIL);
    const form=page.locator("details.add-aircraft-card form"),logbook=form.locator('select[name="evidence"]'),add=form.getByRole("button",{name:"Add aircraft",exact:true});
    const count=()=>browserSqlScalar(`SELECT COUNT(*) FROM aircraft WHERE user_id=${PILOT}`),missing=field=>field.evaluate(node=>node.validity.valueMissing);
    await expect(logbook).toHaveValue("");
    await expect(form.locator('select[name="aircraft_class"]')).toHaveCount(0);
    await form.locator('input[name="registration"]').fill("OK-NEW2");
    await form.getByLabel("Find aircraft type").fill("C172");
    await form.getByRole("option").filter({hasText:/172/}).first().click();
    await expect(form.locator('input[name="icao_type"]')).toHaveValue("C172");
    await expect(form).toContainText("Catalogue hint: SEP");
    await expect(logbook).toHaveValue("");
    await add.click();
    expect(await missing(logbook)).toBe(true);
    await expect(logbook).toBeFocused();

    await logbook.selectOption("EASA");
    const aircraftClass=form.locator('select[name="aircraft_class"]'),context=form.locator('select[name="regulatory_category"]');
    await expect(aircraftClass).toHaveValue("");
    await add.click();
    expect(await missing(aircraftClass)).toBe(true);
    await aircraftClass.selectOption("TMG");
    await expect(context).toHaveValue("");
    await aircraftClass.selectOption("SEP");
    await expectNoHorizontalOverflow(page);
    expect(count()).toBe("0");
    await add.click();
    await expect.poll(()=>browserSqlScalar(`SELECT evidence||'/'||aircraft_class||'/'||regulatory_category FROM aircraft WHERE user_id=${PILOT}`)).toBe("EASA/SEP/AEROPLANE");
    // The next aircraft is asked again, and the stored one opens with its own values.
    await expect(form.locator('input[name="registration"]')).toHaveValue("");
    await expect(logbook).toHaveValue("");
    await page.getByRole("button",{name:"Manage aircraft"}).click();
    const profile=page.getByRole("dialog").locator(".aircraft-profile-editor form").first();
    await expect(profile.locator('select[name="evidence"]')).toHaveValue("EASA");
    await expect(profile.locator('select[name="aircraft_class"]')).toHaveValue("SEP");
  });

  test("a licence form asks only for the date its validity stores, and stores it",async({page})=>{
    await loginBrowserPilot(page,"/credentials",EMAIL);
    await page.goto("/credentials?view=licences");
    const create=page.locator("details.credential-create").filter({has:page.locator('input[name="licence_number"]')}),validity=create.getByLabel("Validity"),until=create.getByLabel("Valid until"),recency=create.getByLabel("Recency until");
    await create.locator("summary").click();
    await expect(validity).toHaveValue("unlimited");
    await expect(until).toHaveCount(0);
    await expect(recency).toHaveCount(0);
    await validity.selectOption("recency");
    await expect(recency).toBeVisible();
    await expect(until).toHaveCount(0);
    await validity.selectOption("date");
    await expect(recency).toHaveCount(0);
    await until.fill("2099-05-31");
    await create.locator('input[name="licence_type"]').fill("PPL(A)");
    await create.locator('input[name="licence_number"]').fill("TEST-DATE-1");
    await expectNoHorizontalOverflow(page);
    await create.getByRole("button",{name:"Add licence"}).click();
    const card=page.locator("details.credential-card").filter({hasText:"TEST-DATE-1"});
    await expect(card).toContainText("Valid until 2099-05-31");
    await card.locator("summary").first().click();
    await expect(card.getByLabel("Valid until").first()).toHaveValue("2099-05-31");
    expect(browserSqlScalar(`SELECT validity_mode||'|'||valid_until FROM pilot_licences WHERE user_id=${PILOT}`)).toBe("date|2099-05-31");
  });

  test("Operation is asked beside the role, starts empty and is saved as chosen",async({page})=>{
    addAircraft();
    await loginBrowserPilot(page,"/flights/new",EMAIL);
    const form=page.locator("#new-flight-manual-form"),operation=form.locator(".entry-section-primary").getByLabel("Operation");
    await form.locator('select[name="registration"]').selectOption("OK-NEW1");
    await expect(form.locator("details.aircraft-context-section")).not.toHaveAttribute("open","");
    await expect(operation).toBeVisible();
    await expect(operation).toHaveValue("");
    await expect(form.locator('[name="operationType"]')).toHaveCount(1);
    for(const width of [360,390,820,1180,1440]){
      await page.setViewportSize({width,height:844});
      await expectNoHorizontalOverflow(page);
      await expect(operation).toBeVisible();
    }
    await operation.selectOption("SP");
    // The choice does not answer who was flying.
    await expect(form.locator('input[name="movementEvidenceRecorded"]:checked')).toHaveCount(0);
    await answerPilotFlying(form,"no");
    await form.locator('input[name="date"]').fill("2026-10-06");
    await form.getByRole("button",{name:"Save draft"}).click();
    await expect(page).toHaveURL(/\/flights\/\d+/,{timeout:15_000});
    expect(browserSqlScalar(`SELECT operation_type FROM flights WHERE user_id=${PILOT}`)).toBe("SP");
  });

  test("print and recency lead to the place where missing holder and licence data is added",async({page})=>{
    addAircraft();
    runBrowserSql(`INSERT INTO flights(user_id,date,evidence,registration,aircraft_type,aircraft_class,regulatory_category,departure,arrival,off_block,takeoff,landing,on_block,role,starts,landings_day,commander)
      VALUES(${PILOT},'2026-10-07','EASA','OK-NEW1','B23','SEP','AEROPLANE','LKLT','LKPR','10:00','10:05','10:45','10:50','PIC',1,1,'First Flight Pilot');`);
    await loginBrowserPilot(page,"/print",EMAIL);
    const licences=/\/credentials\?view=licences$/;
    await expect(page.getByRole("link",{name:"Add the licence number"})).toHaveAttribute("href",licences);
    await page.getByRole("link",{name:"Add the address"}).click();
    await expect(page).toHaveURL(licences);

    for(const path of ["/credentials?view=recency","/credentials"]){
      await page.goto(path);
      await page.locator("main main").getByRole("link",{name:"Add licence"}).click();
      await expect(page).toHaveURL(licences);
    }
    await expect(page.locator(".credential-create>summary").filter({hasText:"Add licence"})).toBeVisible();
  });
});
