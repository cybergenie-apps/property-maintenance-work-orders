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
  mkdirSync(join(root, "node_modules", ".bin"), {recursive:true});
  writeFileSync(join(root, "node_modules", ".bin", "supabase"), mockCli, {mode:0o755});
  return {
    root,
    run: (args, env = {}) => spawnSync(process.execPath, [launcher, ...args], {
      cwd:root, encoding:"utf8", env:{
        PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,MAINTENANCE_TEST_CALLS:join(root,"calls.jsonl"),...env,
      },
    }),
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
  writeFileSync(join(local.root,"artifacts","local-supabase","supabase","config.jsonc"), "{}");
  const unexpectedConfig = local.run(["--reset"]);
  assert.notEqual(unexpectedConfig.status, 0);
  assert.match(unexpectedConfig.stderr, /unexpected configuration/);
  assert.equal(local.calls().some(args=>args[0]==="db"), false);
});
