import { demoDefaults } from "../../scripts/demo-target.mjs";

export default async function checkBrowserServer() {
  // Playwright starts and binds its own server before running global setup.
  const healthy = await fetch(demoDefaults.APP_URL+"/api/health",{
    redirect:"error",signal:AbortSignal.timeout(90000),
  }).then(async response=>response.ok && (await response.json()).ok===true).catch(()=>false);
  if (!healthy) throw new Error("The browser test server could not reach this checkout's demo database.");
}
