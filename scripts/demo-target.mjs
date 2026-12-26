import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";

const root = realpathSync(".");
export const demoWorkdir = join(root,"artifacts","local-supabase");
const configDir = join(demoWorkdir,"supabase");
const configPath = join(configDir,"config.toml");
const projectId = "tenant-maintenance-demo-" + createHash("sha256").update(root).digest("hex").slice(0,16);
export const demoEnvPath = ".env.local";
export const demoDefaults = {
  LOCAL_DEMO_PROJECT_ID:projectId,
  APP_URL:"http://127.0.0.1:3000",
  INTEGRATIONS_MODE:"demo",
  GOOGLE_SIGN_IN_ENABLED:"false",
};
const connectionKeys = ["NEXT_PUBLIC_SUPABASE_URL","NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY","SUPABASE_SERVICE_ROLE_KEY"];
const liveKeys = ["RESEND_API_KEY","STRIPE_SECRET_KEY","TWILIO_API_KEY","TWILIO_API_SECRET"];
const startFirst = "Start the local demo from this checkout with node scripts/local.mjs.";
const redact = (text) => text.replace(/eyJ[\w.-]{30,}|sb_(?:secret|publishable)_[\w.-]+|postgres(?:ql)?:\/\/\S+/g,"[redacted]");

export function readDemoEnvironment(allowMissing = false) {
  const info = lstatSync(demoEnvPath,{throwIfNoEntry:false});
  if (info && !info.isFile()) throw new Error("Move the existing .env.local before setting up the local demo.");
  if (!info && !allowMissing) throw new Error(startFirst);
  const current = info ? parseEnv(readFileSync(demoEnvPath,"utf8")) : {};
  if (info && Object.entries(demoDefaults).some(([name,value])=>current[name]!==value)) {
    throw new Error("Move the existing .env.local before setting up this checkout's local demo.");
  }
  const expected = {...demoDefaults,...current};
  for (const name of [...Object.keys(expected),...connectionKeys]) {
    if (process.env[name] !== undefined && process.env[name] !== expected[name]) {
      throw new Error("Clear the conflicting " + name + " setting before using the local demo.");
    }
  }
  if (process.env.VERCEL_ENV === "production" || liveKeys.some(name=>current[name] || process.env[name])) {
    throw new Error("Use a separate checkout and shell for the local demo.");
  }
  return current;
}

export function demoProject() {
  const source = readFileSync("supabase/config.toml","utf8");
  const expected = source.replace(/^project_id *= *"[^"]+"/m,'project_id = "' + projectId + '"');
  if (expected === source) throw new Error("No Supabase project ID was found in the repository configuration.");
  const directories = [dirname(demoWorkdir),demoWorkdir,configDir,join(demoWorkdir,"cli-home")];
  if (directories.some(path=>{
    const entry = lstatSync(path,{throwIfNoEntry:false});
    return entry && !entry.isDirectory();
  }) ||
      ["config.json","config.jsonc",".env"].some(name=>existsSync(join(configDir,name))) ||
      existsSync(join(demoWorkdir,".env"))) {
    throw new Error("The generated local Supabase directory has unexpected configuration.");
  }
  const config = lstatSync(configPath,{throwIfNoEntry:false});
  if (config && (!config.isFile() || readFileSync(configPath,"utf8")!==expected)) {
    throw new Error("The generated local Supabase configuration does not match this checkout.");
  }
  return {configDir,configPath,expected,exists:!!config};
}

export function copyDemoMigrations() {
  const migrations = join(configDir,"migrations");
  rmSync(migrations,{recursive:true,force:true});
  mkdirSync(configDir,{recursive:true});
  cpSync("supabase/migrations",migrations,{recursive:true});
}

export function localSupabase(args) {
  const dockerHost = process.env.DOCKER_HOST;
  if (dockerHost && !/^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/.test(dockerHost)) {
    throw new Error("Use a local Docker socket for the demo.");
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^(SUPABASE_|PG|DOCKER_CONTEXT$)/i.test(name)));
  const cli = resolve("node_modules/supabase/dist/supabase.js");
  const result = spawnSync(process.execPath,[cli,...args,"--workdir",demoWorkdir],{
    cwd:demoWorkdir,encoding:"utf8",maxBuffer:4*1024*1024,
    env:{...env,SUPABASE_HOME:join(demoWorkdir,"cli-home"),SUPABASE_INTERNAL_IMAGE_REGISTRY:"ghcr.io"},
  });
  if (result.status !== 0) {
    throw new Error(redact((result.stderr || result.stdout || result.error?.message || "Supabase CLI failed.").slice(-4300)));
  }
  return result.stdout;
}

export function demoConnection() {
  const status = parseEnv(localSupabase(["status","-o","env"]));
  const api = status.API_URL ?? status.SUPABASE_URL;
  const publishable = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
  const service = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
  if (!api || !/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(api) || !publishable || !service) {
    throw new Error("The dedicated demo did not report its expected loopback endpoint and keys.");
  }
  return {NEXT_PUBLIC_SUPABASE_URL:api,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:publishable,SUPABASE_SERVICE_ROLE_KEY:service};
}

export function requireDemoTarget() {
  const current = readDemoEnvironment();
  if (!demoProject().exists) throw new Error(startFirst);
  for (const [name,value] of Object.entries(demoConnection())) {
    if (current[name]!==value) throw new Error("The " + name + " setting does not match this checkout's running demo.");
  }
  Object.assign(process.env,current);
  return current;
}
