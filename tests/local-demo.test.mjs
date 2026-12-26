import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";

const launcher = fileURLToPath(new URL("../scripts/local.mjs", import.meta.url));
const config = new URL("../supabase/config.toml", import.meta.url);
const browserConfig = new URL("../playwright.config.ts", import.meta.url).href;
const mockCli = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.MAINTENANCE_TEST_CALLS, JSON.stringify(args) + "\\n");
if (args[0] === "status") {
  console.log("API_URL=http://127.0.0.1:54321");
  console.log("ANON_KEY=synthetic-public");
  console.log("SERVICE_ROLE_KEY=" + (process.env.TEST_WRONG_DEMO_KEY ? "wrong-target" : "synthetic-service"));
}
`;

function checkout(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maintenance-demo-")));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  mkdirSync(join(root, "supabase", "migrations"), {recursive:true});
  copyFileSync(config, join(root, "supabase", "config.toml"));
  writeFileSync(join(root, "supabase", "migrations", "test.sql"), "select 1;\n");
  mkdirSync(join(root, "node_modules", "supabase", "dist"), {recursive:true});
  writeFileSync(join(root, "node_modules", "supabase", "dist", "supabase.js"), mockCli);
  const run = (args, env = {}) => spawnSync(process.execPath, args, {
    cwd:root, encoding:"utf8", env:{
      PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,DOCKER_HOST:"unix:///demo-test.sock",
      MAINTENANCE_TEST_CALLS:join(root,"calls.jsonl"),...env,
    },
  });
  return {
    root,
    run: (args, env) => run([launcher,...args],env),
    browser: env => run(["--import",import.meta.resolve("tsx"),"--input-type=module","-e",`
      import config from ${JSON.stringify(browserConfig)};
      const {command,reuseExistingServer,url,wait} = config.webServer;
      console.log(JSON.stringify({origin:config.use.baseURL,command,reuseExistingServer,
        probesExistingApp:!!url,waitsForOwnApp:wait?.stdout instanceof RegExp}));
    `],env),
    calls: () => {
      const file = join(root, "calls.jsonl");
      return existsSync(file) ? readFileSync(file,"utf8").trim().split("\n").map(line=>JSON.parse(line)) : [];
    },
    settings: () => parseEnv(readFileSync(join(root, ".env.local"), "utf8")),
  };
}

test("reset requires an established demo before running the Supabase CLI", t => {
  const local = checkout(t);
  const reset = local.run(["--reset"]);
  assert.deepEqual(local.calls(), []);
  assert.notEqual(reset.status, 0);
  assert.match(reset.stderr, /start the local demo/i);
});

test("the demo has a checkout-specific project and resets only its verified local database", t => {
  const first = checkout(t);
  const second = checkout(t);
  for (const local of [first, second]) {
    const start = local.run(["--start-only"]);
    assert.equal(start.status, 0, start.stderr);
  }
  assert.ok(first.settings().LOCAL_DEMO_PROJECT_ID);
  assert.notEqual(first.settings().LOCAL_DEMO_PROJECT_ID, second.settings().LOCAL_DEMO_PROJECT_ID);
  const reset = first.run(["--reset"]);
  assert.equal(reset.status, 0, reset.stderr);
  assert.deepEqual(first.calls().at(-1), [
    "db","reset","--local","--workdir",join(first.root,"artifacts","local-supabase"),
  ]);
  const id = first.settings().LOCAL_DEMO_PROJECT_ID;
  assert.equal(first.run(["--start-only"]).status,0);
  assert.equal(first.settings().LOCAL_DEMO_PROJECT_ID,id);
  rmSync(join(first.root,".env.local"));
  rmSync(join(first.root,"artifacts","local-supabase"),{recursive:true});
  assert.equal(first.run(["--start-only"]).status,0);
  assert.notEqual(first.settings().LOCAL_DEMO_PROJECT_ID,id);
});

test("generated app settings cannot change the Docker socket between status and reset", t => {
  const local = checkout(t);
  const start = local.run(["--start-only"]);
  assert.equal(start.status,0,start.stderr);
  const config = join(local.root,".env.local");
  writeFileSync(config,readFileSync(config,"utf8")+"DOCKER_HOST=unix:///other-demo.sock\n");
  const before = local.calls();
  const reset = local.run(["--reset"]);
  assert.notEqual(reset.status,0);
  assert.match(reset.stderr,/settings outside the local demo/);
  assert.deepEqual(local.calls(),before);
});

test("a nonlocal Docker endpoint is refused before running the Supabase CLI", t => {
  const local = checkout(t);
  const start = local.run(["--start-only"],{DOCKER_HOST:"ssh://other-installation.invalid"});
  assert.notEqual(start.status,0);
  assert.match(start.stderr,/local Docker socket/);
  assert.deepEqual(local.calls(),[]);
});

test("invalid options and overlapping lifecycle operations perform no work", t => {
  const local = checkout(t);
  const conflicting = local.run(["--reset","--stop"]);
  assert.notEqual(conflicting.status,0);
  assert.match(conflicting.stderr,/at most one/);
  mkdirSync(join(local.root,"artifacts","local-supabase","operation.lock"),{recursive:true});
  const overlapping = local.run(["--start-only"]);
  assert.notEqual(overlapping.status,0);
  assert.match(overlapping.stderr,/holds the lock/);
  assert.deepEqual(local.calls(),[]);
});

test("a mismatched demo connection prevents reset", t => {
  const local = checkout(t);
  const start = local.run(["--start-only"]);
  assert.equal(start.status, 0, start.stderr);
  const overridden = local.run(["--reset"], {NEXT_PUBLIC_SUPABASE_URL:"https://other-installation.invalid"});
  assert.notEqual(overridden.status, 0);
  assert.match(overridden.stderr, /NEXT_PUBLIC_SUPABASE_URL/);
  const conflicting = local.run(["--reset"], {TEST_WRONG_DEMO_KEY:"1"});
  assert.notEqual(conflicting.status, 0);
  assert.match(conflicting.stderr, /SUPABASE_SERVICE_ROLE_KEY/);
  const generated = join(local.root,"artifacts","local-supabase","supabase");
  writeFileSync(join(generated,"config.jsonc"), "{}");
  const unexpectedConfig = local.run(["--reset"]);
  assert.notEqual(unexpectedConfig.status, 0);
  assert.match(unexpectedConfig.stderr, /unexpected configuration/);
  rmSync(join(generated,"config.jsonc"));
  writeFileSync(join(generated,".env.development.local"), "");
  const unexpectedEnv = local.run(["--reset"]);
  assert.notEqual(unexpectedEnv.status,0);
  assert.match(unexpectedEnv.stderr,/unexpected configuration/);
  assert.equal(local.calls().some(args=>args[0]==="db"), false);
});

test("Playwright requires the verified local configuration and owns its server", t => {
  const local = checkout(t);
  const start = local.run(["--start-only"]);
  assert.equal(start.status,0,start.stderr);
  const foreign = local.browser({APP_URL:"https://other-installation.invalid"});
  assert.notEqual(foreign.status,0);
  assert.match(foreign.stderr,/APP_URL/);
  const result = local.browser();
  assert.equal(result.status,0,result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.origin,"http://127.0.0.1:3000");
  assert.equal(config.reuseExistingServer,false);
  assert.equal(config.probesExistingApp,false);
  assert.equal(config.waitsForOwnApp,true);
  assert.match(config.command,/dev .*--hostname 127\.0\.0\.1 --port 3000/);
});
