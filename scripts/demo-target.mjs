import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";

const root = realpathSync(".");
export const demoWorkdir = join(root,"artifacts","local-supabase");
const configDir = join(demoWorkdir,"supabase");
const configPath = join(configDir,"config.toml");
// Supabase limits its effective local project ID to 40 characters.
const projectPrefix = "tenant-demo-" + createHash("sha256").update(root).digest("hex").slice(0,10) + "-";
const projectPath = join(demoWorkdir,"project-id");
export const demoEnvPath = ".env.local";
export const demoDefaults = {
  APP_URL:"http://127.0.0.1:3000",
  INTEGRATIONS_MODE:"demo",
  GOOGLE_SIGN_IN_ENABLED:"false",
};
const connectionKeys = ["NEXT_PUBLIC_SUPABASE_URL","NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY","SUPABASE_SERVICE_ROLE_KEY"];
const demoKeys = [
  ...Object.keys(demoDefaults),...connectionKeys,"LOCAL_DEMO_PROJECT_ID","APP_TIMEZONE","APP_LINK_SECRET","CRON_SECRET","STRIPE_WEBHOOK_SECRET",
  "TWILIO_ACCOUNT_SID","TWILIO_AUTH_TOKEN","TWILIO_PHONE_NUMBER","TWILIO_VOICE_FORWARD_TO",
];
const liveKeys = ["RESEND_API_KEY","STRIPE_SECRET_KEY","TWILIO_API_KEY","TWILIO_API_SECRET"];
const demoSecrets = {
  APP_LINK_SECRET:/^[a-f0-9]{64}$/,CRON_SECRET:/^[a-f0-9]{64}$/,
  STRIPE_WEBHOOK_SECRET:/^whsec_local_[a-f0-9]{64}$/,TWILIO_AUTH_TOKEN:/^[a-f0-9]{64}$/,
};
const invalidKeyCharacter = /[^\w.-]/;
const startFirst = "Start the local demo from this checkout with node scripts/local.mjs.";
const redact = (text) => text.replace(/eyJ[\w.-]{30,}|sb_(?:secret|publishable)_[\w.-]+|postgres(?:ql)?:\/\/\S+/g,"[redacted]");
let dockerHost;

export function readDemoEnvironment(projectId,allowMissing = false) {
  if (process.env.http_proxy || process.env.HTTP_PROXY) {
    const bypass = (process.env.no_proxy ?? process.env.NO_PROXY ?? "").toLowerCase().split(/[\s,]+/);
    if (!bypass.includes("*") && !["localhost","127.0.0.1"].every(host=>bypass.includes(host))) {
      throw new Error("Add localhost and 127.0.0.1 to NO_PROXY before using the local demo.");
    }
  }
  const info = lstatSync(demoEnvPath,{throwIfNoEntry:false});
  if (info && !info.isFile()) throw new Error("Move the existing .env.local before setting up the local demo.");
  if (!info && !allowMissing) throw new Error(startFirst);
  const current = info ? parseEnv(readFileSync(demoEnvPath,"utf8")) : {};
  const expected = {...demoDefaults,LOCAL_DEMO_PROJECT_ID:projectId};
  if (info && (!projectId || Object.entries(expected).some(([name,value])=>current[name]!==value))) {
    throw new Error("Move the existing .env.local before setting up this checkout's local demo.");
  }
  if (Object.keys(current).some(name=>!demoKeys.includes(name))) {
    throw new Error("The generated .env.local contains settings outside the local demo.");
  }
  if (info && (Object.values(current).some(value=>/[\r\n]/.test(value)) ||
      Object.entries(demoSecrets).some(([key,pattern])=>!pattern.test(current[key] ?? "")))) {
    throw new Error("The generated .env.local contains invalid demo values.");
  }
  for (const name of demoKeys) {
    if (process.env[name] !== undefined && process.env[name] !== (current[name] ?? expected[name])) {
      throw new Error("Clear the conflicting " + name + " setting before using the local demo.");
    }
  }
  if (process.env.VERCEL_ENV === "production" || liveKeys.some(name=>process.env[name])) {
    throw new Error("Use a separate checkout and shell for the local demo.");
  }
  return current;
}

export function demoProject(initialize = false) {
  const directories = [dirname(demoWorkdir),demoWorkdir,configDir,join(demoWorkdir,"cli-home")];
  if (directories.some(path=>{
    const entry = lstatSync(path,{throwIfNoEntry:false});
    return entry && !entry.isDirectory();
  }) ||
      ["config.json","config.jsonc"].some(name=>existsSync(join(configDir,name))) ||
      [demoWorkdir,configDir].some(path=>existsSync(path) &&
        readdirSync(path).some(name=>/^\.env(?:\.|$)/i.test(name)))) {
    throw new Error("The generated local Supabase directory has unexpected configuration.");
  }
  const marker = lstatSync(projectPath,{throwIfNoEntry:false});
  let projectId;
  if (marker) {
    if (!marker.isFile()) throw new Error("The local Supabase project ID must be a generated file.");
    projectId = readFileSync(projectPath,"utf8").trim();
    if (!projectId.startsWith(projectPrefix) || !/^[a-f0-9]{16}$/.test(projectId.slice(projectPrefix.length))) {
      throw new Error("The generated local Supabase project ID does not match this checkout.");
    }
  }
  const source = readFileSync("supabase/config.toml","utf8");
  const projectLine = /^project_id *= *"[^"]+"/m;
  if (!projectLine.test(source)) throw new Error("No Supabase project ID was found in the repository configuration.");
  const config = lstatSync(configPath,{throwIfNoEntry:false});
  const projectConfig = id => source.replace(projectLine,'project_id = "' + id + '"');
  if (config && (!projectId || !config.isFile() || readFileSync(configPath,"utf8")!==projectConfig(projectId))) {
    throw new Error("The generated local Supabase configuration does not match this checkout.");
  }
  if (!projectId && initialize) {
    projectId = projectPrefix + randomBytes(8).toString("hex");
    writeFileSync(projectPath,projectId+"\n",{flag:"wx"});
  }
  return {projectId,configPath,configContents:projectId?projectConfig(projectId):undefined,configExists:!!config};
}

export function copyDemoMigrations() {
  const migrations = join(configDir,"migrations");
  rmSync(migrations,{recursive:true,force:true});
  mkdirSync(configDir,{recursive:true});
  cpSync("supabase/migrations",migrations,{recursive:true});
}

function localDockerHost() {
  let endpoint = process.env.DOCKER_HOST;
  if (!endpoint) {
    const context = spawnSync("docker",["context","inspect","--format","{{.Endpoints.docker.Host}}"],{encoding:"utf8"});
    if (context.status !== 0) throw new Error("Select a local Docker context or set DOCKER_HOST to its local socket.");
    endpoint = context.stdout.trim();
  }
  if (!/^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/.test(endpoint)) {
    throw new Error("Use a local Docker socket for the demo.");
  }
  return endpoint;
}

export function localSupabase(args) {
  dockerHost ??= localDockerHost();
  const env = Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^(SUPABASE_|PG|DOCKER_CONTEXT$)/i.test(name)));
  const cli = resolve("node_modules/supabase/dist/supabase.js");
  const result = spawnSync(process.execPath,[cli,...args,"--workdir",demoWorkdir],{
    cwd:demoWorkdir,encoding:"utf8",maxBuffer:4*1024*1024,
    env:{...env,DOCKER_HOST:dockerHost,SUPABASE_HOME:join(demoWorkdir,"cli-home"),SUPABASE_INTERNAL_IMAGE_REGISTRY:"ghcr.io"},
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
  if (!api || !["http://127.0.0.1:54321","http://localhost:54321"].includes(api) ||
      !publishable || invalidKeyCharacter.test(publishable) || !service || invalidKeyCharacter.test(service)) {
    throw new Error("The dedicated demo did not report its expected loopback endpoint and keys.");
  }
  return {NEXT_PUBLIC_SUPABASE_URL:api,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:publishable,SUPABASE_SERVICE_ROLE_KEY:service};
}

export function requireDemoTarget() {
  const config = demoProject();
  const current = readDemoEnvironment(config.projectId);
  if (!config.configExists) throw new Error(startFirst);
  for (const [name,value] of Object.entries(demoConnection())) {
    if (current[name]!==value) throw new Error("The " + name + " setting does not match this checkout's running demo.");
  }
  return current;
}
