import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  copyDemoMigrations, demoConnection, demoDefaults, demoEnvPath, demoProject, demoWorkdir,
  localSupabase, readDemoEnvironment, requireDemoTarget,
} from "./demo-target.mjs";

function runNode(args) {
  const child = spawnSync(process.execPath,args,{stdio:"inherit"});
  if (child.error) throw child.error;
  return child.status ?? 1;
}

function seedDemo() {
  if (runNode(["--import","tsx","scripts/seed.ts"]) !== 0) throw new Error("The local demo seed did not complete.");
}

function startDemo(ci) {
  const current = readDemoEnvironment(demoProject().projectId,true);
  const config = demoProject(true);
  copyDemoMigrations();
  if (!config.configExists) writeFileSync(config.configPath,config.configContents,{flag:"wx"});
  const excluded = "studio,imgproxy,postgres-meta,realtime,edge-runtime,logflare,vector,supavisor";
  console.log("Starting this checkout's local Supabase stack…");
  try {
    localSupabase(ci ? ["start","--exclude",excluded] : ["start"]);
  } catch (error) {
    throw new Error("Could not start the demo. Start your local Docker runtime and free ports 54320–54324.\n" + error.message);
  }

  const token = () => randomBytes(32).toString("hex");
  const environment = {
    ...demoDefaults,...demoConnection(),LOCAL_DEMO_PROJECT_ID:config.projectId,
    APP_TIMEZONE:"America/Los_Angeles",
    APP_LINK_SECRET:current.APP_LINK_SECRET || token(),
    CRON_SECRET:current.CRON_SECRET || token(),
    STRIPE_WEBHOOK_SECRET:current.STRIPE_WEBHOOK_SECRET || "whsec_local_" + token(),
    TWILIO_ACCOUNT_SID:"AC" + "0".repeat(32),
    TWILIO_AUTH_TOKEN:current.TWILIO_AUTH_TOKEN || token(),
    TWILIO_PHONE_NUMBER:"+14155550120",
    TWILIO_VOICE_FORWARD_TO:"+14155550121",
  };
  const temp = join(demoWorkdir,"app-env-" + process.pid);
  writeFileSync(temp,Object.entries(environment).map(([key,value])=>key+"="+value).join("\n")+"\n",{mode:0o600,flag:"wx"});
  renameSync(temp,demoEnvPath);
}

const [mode,...extra] = process.argv.slice(2);
if (mode==="--test-e2e" && extra.some(option=>/^--config(?:=|$)|^-c/.test(option))) {
  throw new Error("The demo test runner uses this checkout's Playwright configuration.");
}
const testCommand = mode==="--test-db" ? ["--import","tsx","tests/database.test.ts"] :
  mode==="--test-e2e" ? ["node_modules/@playwright/test/cli.js","test","--config","playwright.config.ts"] : null;
if (!testCommand && (extra.length || mode && !["--ci","--start-only","--seed","--reset","--stop"].includes(mode))) {
  throw new Error("Choose one local demo operation. See docs/DEPLOY.md for the commands.");
}

demoProject();
mkdirSync(demoWorkdir,{recursive:true});
const lock = join(demoWorkdir,"operation.lock");
try {
  mkdirSync(lock);
} catch (error) {
  if (error.code === "EEXIST") throw new Error("A local demo operation holds the lock. See docs/DEPLOY.md.");
  throw error;
}
try {
  if (testCommand) {
    process.exitCode = runNode([...testCommand,...extra]);
  } else if (mode === "--reset") {
    requireDemoTarget();
    copyDemoMigrations();
    localSupabase(["db","reset","--local"]);
    rmSync("artifacts/demo.json",{force:true});
    console.log("Local demo database reset. Run npm run demo:seed.");
  } else if (mode === "--stop") {
    if (!demoProject().configExists) throw new Error("This checkout has no dedicated demo to stop. See docs/DEPLOY.md.");
    localSupabase(["stop"]);
    console.log("This checkout's demo is stopped.");
  } else if (mode === "--seed") {
    seedDemo();
  } else {
    startDemo(mode === "--ci");
    if (mode !== "--start-only") {
      seedDemo();
      console.log("Local demo ready. Use npm run dev and open " + demoDefaults.APP_URL + ".");
    }
  }
} finally {
  rmdirSync(lock);
}
