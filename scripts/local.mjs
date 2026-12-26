import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  copyDemoMigrations, demoConnection, demoDefaults, demoEnvPath, demoProject, demoWorkdir,
  localSupabase, readDemoEnvironment, requireDemoTarget,
} from "./demo-target.mjs";

const args = process.argv.slice(2);
if (args.includes("--reset")) {
  requireDemoTarget();
  copyDemoMigrations();
  localSupabase(["db","reset","--local"]);
  rmSync("artifacts/demo.json",{force:true});
  console.log("Local demo database reset. Run npm run demo:seed.");
} else if (args.includes("--stop")) {
  if (demoProject().exists) localSupabase(["stop"]);
  console.log("This checkout's demo is stopped.");
} else {
  const current = readDemoEnvironment(true);
  const config = demoProject();
  copyDemoMigrations();
  if (!config.exists) writeFileSync(config.configPath,config.expected,{flag:"wx"});
  const excluded = "studio,imgproxy,postgres-meta,realtime,edge-runtime,logflare,vector,supavisor";
  console.log("Starting this checkout's local Supabase stack…");
  try {
    localSupabase(args.includes("--ci") ? ["start","--exclude",excluded] : ["start"]);
  } catch (error) {
    throw new Error("Could not start the demo. Start your local Docker runtime and free ports 54320–54324.\n" + error.message);
  }

  const token = () => randomBytes(32).toString("hex");
  const environment = {
    ...demoDefaults,...demoConnection(),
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
  if (!args.includes("--start-only")) {
    const seed = spawnSync("npm",["run","demo:seed"],{stdio:"inherit",shell:process.platform==="win32"});
    if (seed.status !== 0) process.exit(seed.status ?? 1);
    console.log("Local demo ready. Use npm run dev and open " + demoDefaults.APP_URL + ".");
  }
}
