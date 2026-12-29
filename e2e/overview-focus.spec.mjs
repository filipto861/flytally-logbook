import {test,expect} from "@playwright/test";
import {expectNoHorizontalOverflow,loginBrowserPilot} from "./browser-actions.mjs";

test("Overview keeps total hours in view and reveals comparisons on demand",async({page})=>{
  test.skip(process.env.FLYTALLY_AUTH_BROWSER!=="1","Requires the disposable browser fixture.");
  await loginBrowserPilot(page,"/dashboard");
  const period=page.getByLabel("Chart period and logbook");
  const plot=page.getByRole("slider",{name:"Monthly flying time"});
  const breakdown=page.getByRole("region",{name:"Flying summary"});
  await expect(period).toHaveValue("total-12");
  await expect(page.locator(".ov-hours")).toContainText("All time");
  await expect(plot).toHaveAttribute("aria-valuemax","11");
  await expect(breakdown.getByText("Compare years")).toBeHidden();
  await breakdown.getByText("Flight breakdown").click();
  await breakdown.getByText("Compare years").click();
  await expect(breakdown.getByText("All flights").last()).toBeVisible();
  await period.selectOption("easa-24");
  await expect(plot).toHaveAttribute("aria-valuemax","23");
  await plot.press("Home");
  await expect(plot).toHaveAttribute("aria-valuenow","0");
  await plot.press("ArrowRight");
  await expect(plot).toHaveAttribute("aria-valuenow","1");
  await plot.press("End");
  await expect(plot).toHaveAttribute("aria-valuenow","23");
  for(const width of [320,390,820,1024,1440]){
    await page.setViewportSize({width,height:900});
    await expectNoHorizontalOverflow(page);
  }
  await period.selectOption("ull-12");
  await expect(plot).toHaveAttribute("aria-valuenow","11");
  await expect(page.locator(".d1v11-recency-primary")).toHaveAttribute("href","/credentials");
  expect((await page.locator(".d1v11-recency-primary").boundingBox()).height).toBeGreaterThanOrEqual(44);
});
