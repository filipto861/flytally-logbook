import { defineConfig,devices } from "@playwright/test";


export default defineConfig({
  testDir:"./e2e",
  timeout:30_000,
  expect:{timeout:5_000},
  fullyParallel:false,
  // Authenticated browser tests share one isolated mutable PostgreSQL fixture; serialize across projects locally and in CI.
  workers:1,
  retries:process.env.CI?1:0,
  reporter:process.env.CI?[["line"],["html",{outputFolder:"playwright-report",open:"never"}]]:"line",
  use:{
    baseURL:"http://127.0.0.1:3000",
    trace:"retain-on-failure",
    screenshot:"only-on-failure",
    video:"off",
    // The push-notification invitation opens over the page 1.2 s after load when the browser
    // reports Notification.permission "default". Playwright's headless shell reports "denied" and
    // full Chromium "default", so start dismissed to get the same page in both.
    storageState:{cookies:[],origins:[{origin:"http://127.0.0.1:3000",localStorage:[
      {name:"flytally.push-onboarding.dismissed-until.v1",value:"9999999999999"},
    ]}]},
  },
  projects:[
    {name:"desktop-chromium",use:{...devices["Desktop Chrome"]}},
    {name:"mobile-chromium",grepInvert:/@self-managed-presentation/,use:{...devices["Pixel 7"]}},
  ],
  webServer:{
    command:"npm start",
    url:"http://127.0.0.1:3000",
    reuseExistingServer:false,
    timeout:120_000,
  },
});
