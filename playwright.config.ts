import { defineConfig } from "@playwright/test";
import { demoDefaults, requireDemoTarget } from "./scripts/demo-target.mjs";

const environment = requireDemoTarget();
Object.assign(process.env,environment);

export default defineConfig({
  testDir:"tests/browser",
  globalSetup:"./tests/browser/ready.ts",
  fullyParallel:false,
  workers:1,
  timeout:120000,
  expect:{timeout:10000},
  reporter:[["list"],["html",{open:"never"}]],
  use:{
    baseURL:demoDefaults.APP_URL,headless:true,actionTimeout:12000,navigationTimeout:25000,trace:"retain-on-failure",screenshot:"only-on-failure",
    viewport:{width:1360,height:940},
    channel:process.env.PLAYWRIGHT_CHROME === "1" ? "chrome" : undefined,
    launchOptions:process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}:undefined,
  },
  webServer:{
    command:"npm run dev -- --hostname 127.0.0.1 --port 3000",
    env:{...environment,NODE_ENV:"development",NEXT_TELEMETRY_DISABLED:"1"},
    wait:{stdout:/Ready in/},timeout:120000,reuseExistingServer:false,
    stdout:"pipe",stderr:"pipe",
  },
});
