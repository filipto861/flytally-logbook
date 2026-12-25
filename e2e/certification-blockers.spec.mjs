import { test,expect } from "@playwright/test";
import { answerPilotFlying,loginBrowserPilot } from "./browser-actions.mjs";
import { runBrowserFlightFixtureCleanup } from "./browser-db.mjs";

test("a flight that could not be certified lists every blocker and leads to its field",async({page},testInfo)=>{
  test.skip(process.env.FLYTALLY_AUTH_BROWSER!=="1","Requires the isolated browser database.");
  test.setTimeout(60_000);
  const note=`Certification blocker list ${testInfo.project.name}`,cleanup=()=>runBrowserFlightFixtureCleanup(`DELETE FROM flights WHERE user_id=9001 AND note='${note}' AND certified_at IS NULL;`);
  cleanup();
  try{
    await loginBrowserPilot(page,"/flights/new");
    const form=page.locator("#new-flight-manual-form");
    await form.locator('select[name="registration"]').selectOption("OK-E2E");
    await form.locator('input[name="landingsDay"]').fill("1");
    await answerPilotFlying(form,"yes");
    // Flight times are 24-hour UTC text whatever the device's locale is.
    const landing=form.getByRole("textbox",{name:"Landing",exact:true});
    await expect(landing).toHaveAttribute("inputmode","numeric");
    for(const typed of ["0930","930","9:30","09.30","09:30"]){
      await landing.fill("");
      await landing.pressSequentially(typed);
      await landing.press("Tab");
      await expect(landing).toHaveValue("09:30");
    }
    await landing.fill("25:00");
    await landing.press("Tab");
    await expect(form.getByRole("alert").filter({hasText:"Landing must be a 24-hour UTC time"})).toBeVisible();
    await expect(landing).toHaveAttribute("aria-invalid","true");
    await landing.fill("");
    await form.locator('textarea[name="note"]').evaluate((field,value)=>{
      for(let node=field.parentElement;node;node=node.parentElement)if(node.tagName==="DETAILS")node.open=true;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(field,value);
      field.dispatchEvent(new Event("input",{bubbles:true}));
    },note);
    await form.getByRole("button",{name:"Save & certify flight"}).click();
    const alert=page.getByRole("alert").filter({hasText:"Flight saved as draft — not certified."});
    await expect(alert).toBeVisible({timeout:15_000});
    expect(await alert.getByRole("listitem").count()).toBeGreaterThan(1);
    await alert.getByRole("button",{name:"Departure place is required."}).click();
    await expect(page.locator('#main-content input[name="departure"]')).toBeFocused();
  }finally{cleanup()}
});
