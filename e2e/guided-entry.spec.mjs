import {test,expect} from "@playwright/test";
import {expectNoHorizontalOverflow,loginBrowserPilot} from "./browser-actions.mjs";
import {browserSqlScalar,runBrowserSql,runBrowserFlightFixtureCleanup} from "./browser-db.mjs";

test.skip(process.env.FLYTALLY_AUTH_BROWSER!=="1","Requires the disposable browser fixture.");

test("guided entry keeps the same evidence in the full form and routes review back to the missing field",async({page})=>{
  test.setTimeout(60000);
  await loginBrowserPilot(page,"/dashboard");
  await page.getByRole("button",{name:"Add flight",exact:true}).first().click();
  await page.getByRole("dialog",{name:"Add flight"}).getByRole("link",{name:/Enter manually/}).click();
  const form=page.locator("#new-flight-manual-form");
  const next=form.getByRole("button",{name:"Continue",exact:true});
  await expect(form.locator('[name="date"]')).toBeVisible();
  await expect(form.locator('[name="registration"]')).toBeHidden();
  await expect(form.getByRole("button",{name:"Save draft"})).toHaveCount(0);
  await form.locator('[name="departure"]').fill("LKLT");
  await form.locator('[name="arrival"]').fill("LKPR");
  await form.getByRole("button",{name:"Swap airports"}).click();
  await next.click();
  await expect(form.locator('[name="registration"]')).toBeVisible();
  await form.getByRole("button",{name:"Review",exact:true}).last().click();
  await form.getByRole("region",{name:"Manual flight review"}).getByRole("button",{name:"Aircraft",exact:true}).click();
  await expect(form.locator('[name="registration"]')).toBeFocused();
  await form.locator('[name="registration"]').selectOption("OK-E2E");
  await next.click();
  await expect(form.locator('[name="landingsDay"]')).toHaveValue("");
  await expect(form.locator('[name="landingsNight"]')).toHaveValue("");
  await expectNoHorizontalOverflow(page);
  await next.click();
  await expect(form.locator("details.entry-section-optional")).toHaveJSProperty("open",true);
  const note=`Guided draft ${test.info().project.name}`;
  await form.locator('textarea[name="note"]').fill(note);
  await form.getByRole("button",{name:"Review flight",exact:true}).click();
  await expect(form.locator(".entry-certification-summary")).toContainText("LKPR → LKLT");
  await expect(form.locator(".entry-certification-summary")).toContainText("OK-E2E");
  await page.getByRole("button",{name:"Manual entry"}).click();
  await expect(form.locator('[name="departure"]')).toHaveValue("LKPR");
  await expect(form.locator('[name="registration"]')).toHaveValue("OK-E2E");
  await page.getByRole("button",{name:"Guided",exact:true}).click();
  await expect(form).toHaveAttribute("data-guide","4");
  await expectNoHorizontalOverflow(page);
  await form.getByRole("button",{name:"Edit route"}).click();
  await expect(form.locator('[name="arrival"]')).toHaveValue("LKLT");
  await form.locator(".ft-guide-actions").getByRole("button",{name:"Review"}).click();
  const where=`user_id=9001 AND note='${note}' AND certified_at IS NULL`;
  try{
    await form.getByRole("button",{name:"Save draft",exact:true}).click();
    await expect(page).toHaveURL(/\/flights\/\d+/,{timeout:15000});
    expect(browserSqlScalar(`SELECT concat_ws('|',departure,arrival,registration) FROM flights WHERE ${where}`)).toBe("LKPR|LKLT|OK-E2E");
  }finally{runBrowserFlightFixtureCleanup(`DELETE FROM flights WHERE ${where};`)}
});

test("GPS entry opens the file picker before creating a record",async({page})=>{
  test.setTimeout(60000);
  await loginBrowserPilot(page,"/dashboard");
  await page.getByRole("button",{name:"Add flight",exact:true}).first().click();
  await page.getByRole("dialog",{name:"Add flight"}).getByRole("link",{name:/Import GPS/}).click();
  const picker=page.waitForEvent("filechooser");
  await page.getByRole("button",{name:/Upload a KML/}).click();
  await (await picker).setFiles([]);
  await expectNoHorizontalOverflow(page);
});

test("administration restricts access and keeps account actions separate from search",async({page})=>{
  await loginBrowserPilot(page,"/dashboard");
  await page.goto("/admin?view=people");
  await expect(page).toHaveURL(/\/dashboard$/);
  const oldRole=browserSqlScalar("SELECT role FROM users WHERE id=9001");
  expect(oldRole).toBe("user");
  try{
    runBrowserSql("UPDATE users SET role='admin' WHERE id=9001");
    await page.goto("/admin");
    await expect(page.getByRole("heading",{name:"Administration"})).toBeVisible();
    const nav=page.getByRole("navigation",{name:"Administration",exact:true});
    await nav.getByRole("link",{name:"People"}).click();
    await page.getByLabel("Find a user").fill("browser-friend");
    await expect(page.locator(".ft-people tbody tr")).toHaveCount(1);
    await page.getByRole("button",{name:/Manage browser-friend/}).click();
    await expect(page.getByRole("dialog")).toContainText("Deactivate account");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await nav.getByRole("link",{name:"System"}).click();
    await expect(page.getByText("Database and logbook checks")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  }finally{runBrowserSql("UPDATE users SET role='user' WHERE id=9001")}
});
