import { test,expect } from "@playwright/test";
import { answerPilotFlying,loginBrowserPilot } from "./browser-actions.mjs";

// playwright.config.mjs starts every other spec with the push invitation dismissed. This one
// starts without that, and with the "default" permission a new pilot has (the headless shell
// reports "denied").
test.use({storageState:{cookies:[],origins:[]}});

// KNOWN ISSUE: this records what the app does today, not what it should do. When the invitation
// no longer covers the form, change the blocked click below to a plain successful one.
test("KNOWN ISSUE: the push invitation covers Save on the new flight form until it is dismissed",{annotation:{type:"issue",description:"The push invitation blocks form buttons for pilots who have not answered it."}},async({page})=>{
  test.skip(process.env.FLYTALLY_AUTH_BROWSER!=="1","Requires the isolated browser database.");
  await page.addInitScript(()=>Object.defineProperty(Notification,"permission",{configurable:true,get:()=>"default"}));
  await loginBrowserPilot(page,"/flights/new");

  const invitation=page.getByRole("dialog",{name:"Enable FlyTally notifications"});
  await expect(invitation).toBeVisible({timeout:10_000});
  const form=page.locator("#new-flight-manual-form");
  await form.locator('select[name="registration"]').selectOption("OK-E2E");
  await form.locator('input[name="landingsDay"]').fill("1");
  await form.locator('input[name="landingsNight"]').fill("0");
  await answerPilotFlying(form,"yes");
  const save=form.getByRole("button",{name:"Save & certify flight"});
  await expect(save).toBeEnabled();
  // A trial click runs Playwright's checks, including what lies on top, without clicking.
  const blocked=await save.click({trial:true,timeout:3_000}).then(()=>"",error=>String(error.message));
  expect(blocked).toMatch(/push-onboarding[\s\S]*intercepts pointer events/);

  await invitation.getByRole("button",{name:"Not now"}).last().click();
  await expect(invitation).toHaveCount(0);
  await save.click({trial:true});
});
