import { test,expect } from "@playwright/test";
import { expectNoHorizontalOverflow,loginBrowserPilot } from "./browser-actions.mjs";
import { browserSqlScalar,newSignatureHistoryFlight } from "./browser-db.mjs";

const authenticatedBrowser=process.env.FLYTALLY_AUTH_BROWSER==="1";

test("an instructor signs, revokes and signs again, and the pilot's audit page shows all three",async({page,browser,baseURL})=>{
  test.skip(!authenticatedBrowser,"Signature history needs the isolated local database.");
  test.setTimeout(90_000);
  const flightId=newSignatureHistoryFlight(),reason="Wrong exercise signed";
  await loginBrowserPilot(page,`/flights/${flightId}`);
  await page.getByRole("button",{name:"Request approval from Browser Instructor"}).click();
  const requestId=()=>browserSqlScalar(`SELECT COALESCE(MAX(id),0) FROM flight_participations WHERE source_flight_id=${flightId} AND status='pending'`);
  await expect.poll(requestId).not.toBe("0");
  const review=`/connections/shared/${requestId()}`;

  const context=await browser.newContext({baseURL});
  try{
    const instructor=await context.newPage();
    await loginBrowserPilot(instructor,review,"browser-friend@example.test");
    await instructor.getByRole("button",{name:"Sign only"}).click();
    await expect(instructor).toHaveURL(/\/connections(?:\?|$)/);

    await instructor.goto(review);
    await expect(instructor.getByRole("heading",{name:"SIGNED IN FLYTALLY"})).toBeVisible();
    await instructor.getByText("Revoke verification…").click();
    await instructor.getByLabel("Reason").fill(reason);
    await instructor.getByRole("button",{name:"Revoke verification"}).click();
    await expect(instructor.getByRole("heading",{name:"VERIFICATION REVOKED"})).toBeVisible();
    await expectNoHorizontalOverflow(instructor);

    await instructor.getByRole("button",{name:"Sign again",exact:true}).click();
    await expect(instructor).toHaveURL(/\/connections(?:\?|$)/);
  }finally{await context.close()}

  await page.goto(`/flights/${flightId}/audit`);
  const entries=page.locator(".flight-audit-list article").filter({hasText:"Browser Instructor · INSTRUCTOR"});
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0)).toContainText("signed");
  await expect(entries.nth(0)).toContainText("A later entry below shows what happened next");
  await expect(entries.nth(1)).toContainText("revoked");
  await expect(entries.nth(1)).toContainText(reason);
  await expect(entries.nth(2)).toContainText("signed");
  await expect(entries.nth(2)).not.toContainText("A later entry");
  await expect(page.getByText(reason)).toHaveCount(1);
  await expectNoHorizontalOverflow(page);
});
