import { test,expect } from "@playwright/test";
import { answerPilotFlying,loginBrowserPilot } from "./browser-actions.mjs";

const invitation=page=>page.getByRole("region",{name:"Enable FlyTally notifications"});

// The invitation needs the "default" permission a new pilot has; the headless shell reports "denied".
async function loginWithPermission(page,returnTo,permission="default"){
  await page.addInitScript(value=>Object.defineProperty(Notification,"permission",{configurable:true,get:()=>value}),permission);
  await loginBrowserPilot(page,returnTo);
}
async function openAndWaitForPushConfig(page,path){
  const config=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/push/config");
  await page.goto(path);
  await config;
}

test.beforeEach(()=>{test.skip(process.env.FLYTALLY_AUTH_BROWSER!=="1","Requires the isolated browser database.")});

test("the push invitation never opens on a page where a pilot enters or certifies a flight",async({page})=>{
  test.setTimeout(60_000);
  let configRequests=0;
  page.on("request",request=>{if(new URL(request.url()).pathname==="/api/push/config")configRequests+=1});
  await loginWithPermission(page,"/flights/new");
  const form=page.locator("#new-flight-manual-form");
  await form.locator('select[name="registration"]').selectOption("OK-E2E");
  await answerPilotFlying(form,"yes");
  // Longer than the old invitation needed to open over the form.
  await page.waitForTimeout(3_000);
  await expect(invitation(page)).toHaveCount(0);
  for(const name of ["Save draft","Save & certify flight"])await form.getByRole("button",{name}).click({trial:true});
  await page.getByRole("button",{name:"Add aircraft"}).first().click();
  const dialog=page.getByRole("dialog",{name:"Add aircraft"});
  await dialog.getByRole("button",{name:"Add aircraft",exact:true}).click({trial:true});
  expect(configRequests,"the invitation must not even be prepared here").toBe(0);
});

test("on the dashboard the invitation takes its own space and gives way to a form or a dialog",async({page})=>{
  test.setTimeout(60_000);
  await loginWithPermission(page,"/dashboard");
  const card=invitation(page);
  await expect(card).toBeVisible({timeout:10_000});
  await expect(card).not.toHaveAttribute("aria-modal","true");

  // At the end of the page nothing is hidden behind it.
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await expect.poll(()=>page.evaluate(()=>{
    const card=document.querySelector(".push-onboarding").getBoundingClientRect();
    return [...document.querySelectorAll("#main-content .shell-workspace *, #main-content footer *")]
      .map(element=>element.getBoundingClientRect())
      .filter(box=>box.width&&box.height&&box.bottom>card.top+1&&box.top<card.bottom-1&&box.right>card.left+1&&box.left<card.right-1).length;
  })).toBe(0);

  // Whatever opens over or inside the page later, the invitation makes room for it.
  for(const markup of ['<form id="probe"><input aria-label="Probe"></form>','<div id="probe" role="dialog" aria-modal="true">Probe</div>']){
    await page.evaluate(html=>document.getElementById("main-content").insertAdjacentHTML("beforeend",html),markup);
    await expect(card).toHaveCount(0);
    await page.evaluate(()=>document.getElementById("probe").remove());
    await expect(card).toBeVisible();
  }

  await card.getByRole("button",{name:"Not now"}).last().click();
  await expect(card).toHaveCount(0);
  const days=await page.evaluate(()=>(Number(localStorage.getItem("flytally.push-onboarding.dismissed-until.v1"))-Date.now())/86_400_000);
  expect(days).toBeGreaterThan(13);
  await page.reload();
  await page.waitForTimeout(2_000);
  await expect(card).toHaveCount(0);
});

for(const permission of ["denied","granted"])test(`the invitation respects the browser permission "${permission}"`,async({page})=>{
  await loginWithPermission(page,"/profile",permission);
  await openAndWaitForPushConfig(page,"/dashboard");
  await page.waitForTimeout(1_000);
  await expect(invitation(page)).toHaveCount(0);
});
