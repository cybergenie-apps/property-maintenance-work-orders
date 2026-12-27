import { prepareTwilioSms, submitTwilioSms, twilioInboundMessageTime } from "../lib/twilio";
import { deadlineStatus } from "../lib/deadlines";
import { tenantAccount } from "../lib/tenant-account";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { definition } from "../lib/definition";
import type { AppDefinition, Entity } from "../lib/model";
import { allowedPayments } from "../lib/payment-rules";
import { csvCell, readCsv } from "../lib/csv";
import { e164, localInput, moneyCents, normalizeDraft, toInstant, totalAmount } from "../lib/validation";

const app:AppDefinition = definition;
test("vertical forms and transitions only reference supported business records", () => {
  const kinds = new Set(app.entities.map(({key})=>key));
  assert.equal(kinds.size,app.entities.length);
  for (const entity of app.entities) {
    for (const field of entity.fields) if(field.target) assert.ok(kinds.has(field.target),entity.key+"."+field.key);
    for (const next of Object.values(entity.flow ?? {})) {
      assert.ok(next.every((state)=>entity.states.includes(state)),entity.key);
    }
    if(entity.reserve?.occurrence) assert.ok(entity.fields.some(({key})=>key===entity.reserve?.occurrence),entity.key);
    for(const link of entity.conversion ?? []) assert.ok(kinds.has(link.target),entity.key);
  }
  for (const mode of app.intake) {
    const entity = app.entities.find(({key})=>key===mode.kind)!;
    assert.ok(entity?.states.includes(mode.status),mode.key);
    assert.ok(mode.fields.every((key)=>entity.fields.some((field)=>field.key===key)),mode.key);
    if (mode.catalog) assert.ok(kinds.has(mode.catalog));
  }
});
test("locations normalize daylight-saving gaps and overlaps", () => {
  assert.equal(toInstant("2026-03-08T01:30","America/Los_Angeles"),"2026-03-08T09:30:00.000Z");
  assert.throws(()=>toInstant("2026-03-08T02:30","America/Los_Angeles"),/does not occur/);
  assert.throws(()=>toInstant("2026-02-31T12:00","America/Los_Angeles"),/calendar date/);
  assert.equal(toInstant("2026-11-01T01:30","America/Los_Angeles"),"2026-11-01T08:30:00.000Z");
  assert.equal(localInput("2026-11-01T09:30:00Z","America/Los_Angeles"),"2026-11-01T01:30");
});
test("totals use integer cents and enforce bounds", () => {
  assert.equal(moneyCents("10.03"),1003);
  assert.throws(()=>moneyCents("1.001"),/two decimals/);
  assert.equal(totalAmount({discount:500,tax_percent:10,fees:250,line_items:[
    {description:"Work",quantity:3,unit_cents:2050},
  ]}),6465);
});
test("form normalization rejects empty required fields and preserves server-derived fields", () => {
  const entity:Entity = {key:"sample",label:"Sample",plural:"Samples",description:"Demo",icon:"inbox",section:"operations",
    fields:[{key:"guest",label:"Guest",type:"text",required:true}],states:["new"]};
  assert.throws(()=>normalizeDraft(entity,{title:"Sample",kind:"sample",data:{guest:""}},"UTC"),/required/);
  const previous = {data:{guest:"Avery",paid_cents:340}};
  assert.deepEqual(normalizeDraft(entity,{title:"Sample",kind:"sample",data:{paid_cents:0}},"UTC",previous),
    {guest:"Avery",paid_cents:340,timezone:"UTC"});
});
test("CSV round trips quoted values safely and blocks spreadsheet formula execution", () => {
  assert.deepEqual(readCsv('title,note\r\n"Avery, Casey","Line 1\nLine ""2"""'),[{title:"Avery, Casey",note:'Line 1\nLine "2"'}]);
  assert.throws(()=>readCsv("title,title\nA,B"),/unique/);
  assert.equal(csvCell("=SUM(A1:A2)"),'"\'=SUM(A1:A2)"');
});
test("deposit and balance rules use posted payments and exclude expired holds", () => {
  const entity:Pick<Entity,"payments"> = {payments:[{purpose:"deposit",label:"Deposit",states:["accepted"],amount:"deposit"},
    {purpose:"balance",label:"Balance",states:["accepted"],amount:"balance"}]};
  const row = {status:"accepted",amount_cents:1500,hold_until:null,data:{deposit:300,paid_cents:300}};
  assert.deepEqual(allowedPayments(entity,row).map(({amount})=>amount),[1200]);
  assert.equal(allowedPayments(entity,{...row,hold_until:"2000-01-01T00:00:00Z"}).length,0);
});
test("phone numbers normalize country codes for transactional consent", () => {
  assert.equal(e164("(415) 555-0101"),"+14155550101");
  assert.equal(e164("+44 20 7946 0018"),"+442079460018");
  assert.equal(e164("not a phone"),"");
});

test("work order targets separate upcoming, overdue, and resolved work", () => {
  const now = Date.parse("2026-07-07T15:00:00Z");
  const ticket = {status:"new",data:{resolution_due_at:"2026-07-08T15:00:00Z"}};
  assert.equal(deadlineStatus(ticket,now),"due_soon");
  assert.equal(deadlineStatus(ticket,now-1),"later");
  assert.equal(deadlineStatus(ticket,now+86400000),"overdue");
  assert.equal(deadlineStatus({...ticket,status:"completed"},now+86400000),"resolved");
  assert.equal(deadlineStatus({...ticket,data:{}},now),"no_target");
});

test("property triage groups active requests and scheduled visits without double-counting linked work", async () => {
  const {propertyTriage} = await import("../lib/triage");
  const { now, future, due } = {now:Date.parse("2026-11-27T12:00:00Z"),future:"2026-11-28T14:00:00Z",due:"2026-11-27T10:00:00Z"};
  const inputs = [
    {id:"p1",kind:"location",title:"Main",data:{}},
    {id:"req",kind:"request",status:"new",location_id:"p1",data:{priority:"Emergency",resolution_due_at:due}},
    {id:"work",kind:"ticket",status:"scheduled",location_id:"p1",parent_id:"req",starts_at:future,data:{priority:"Emergency",resolution_due_at:due}},
  ].map(row => ({
    title:"Synthetic work",status:"active",customer_id:null,location_id:null,assignee_id:null,parent_id:null,
    starts_at:null,ends_at:null,hold_until:null,amount_cents:0,version:1,
    created_at:"2026-11-27T08:00:00Z",updated_at:"2026-11-27T08:00:00Z",...row,
  })) as import("../lib/model").AppRecord[];
  const [building] = propertyTriage(inputs,now);
  assert.deepEqual(building.items.emergency.map(row => row.id),["req"]);
  assert.deepEqual(building.items.overdue.map(row => row.id),["req"]);
  assert.deepEqual(building.items.upcoming.map(row => row.id),["work"]);
});

test("Twilio sends a form request and separates accepted, retryable, and unknown results", async (t) => {
  const environment = {
    APP_URL: "https://example.invalid",
    TWILIO_ACCOUNT_SID: "AC" + "0".repeat(32),
    TWILIO_AUTH_TOKEN: "synthetic-webhook-token",
    TWILIO_API_KEY: "SK" + "0".repeat(32),
    TWILIO_API_SECRET: "synthetic-api-secret",
    TWILIO_PHONE_NUMBER: "+14155550120",
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const job = {
    id: "54fa5f34-1ccb-47c1-8a91-939f98a43607",
    recipient: "+14155550113",
    body: "A & B. Reply STOP to opt out.",
  };
  assert.throws(() => prepareTwilioSms({ ...job, body: "x".repeat(1601) }), /1,600 characters/);
  const message = prepareTwilioSms(job);
  const sid = "SM" + "1".repeat(32);
  let response: Response | Error = Response.json({ sid, status: "queued" }, { status: 201 });
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.twilio.com/2010-04-01/Accounts/" + environment.TWILIO_ACCOUNT_SID + "/Messages.json");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("Authorization"),
      "Basic " + Buffer.from(environment.TWILIO_API_KEY + ":" + environment.TWILIO_API_SECRET).toString("base64"));
    assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init.body))), {
      From: environment.TWILIO_PHONE_NUMBER,
      To: job.recipient,
      Body: job.body,
      StatusCallback: environment.APP_URL + "/api/webhooks/twilio/status?job=" + job.id,
    });
    if (response instanceof Error) throw response;
    return response;
  });

  assert.deepEqual(await submitTwilioSms(message), { status: "sent", id: sid, error: null });
  response = new Response(null, { status: 429 });
  assert.equal((await submitTwilioSms(message)).status, "retry");
  response = new Response(null, { status: 400 });
  assert.equal((await submitTwilioSms(message)).status, "failed");
  response = new Response(null, { status: 503 });
  assert.equal((await submitTwilioSms(message)).status, "unconfirmed");
  response = new Error("Synthetic connection failure");
  assert.equal((await submitTwilioSms(message)).status, "unconfirmed");
  assert.equal(fetchMock.mock.callCount(), 5);
});

test("Twilio consent uses the verified inbound Message resource time", async (t) => {
  const environment = {
    INTEGRATIONS_MODE: "live",
    TWILIO_ACCOUNT_SID: "AC" + "0".repeat(32),
    TWILIO_AUTH_TOKEN: "synthetic-webhook-token",
    TWILIO_API_KEY: "SK" + "0".repeat(32),
    TWILIO_API_SECRET: "synthetic-api-secret",
    TWILIO_PHONE_NUMBER: "+14155550120",
  };
  const previous = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const message = {
    sid: "SM" + "1".repeat(32),
    account_sid: environment.TWILIO_ACCOUNT_SID,
    direction: "inbound",
    from: "+14155550113",
    to: environment.TWILIO_PHONE_NUMBER,
    date_created: "Sun, 29 Nov 2026 10:25:00 +0000",
  };
  let response = Response.json(message);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.twilio.com/2010-04-01/Accounts/" + message.account_sid + "/Messages/" + message.sid + ".json");
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(new Headers(init.headers).get("Authorization"),
      "Basic " + Buffer.from(environment.TWILIO_API_KEY + ":" + environment.TWILIO_API_SECRET).toString("base64"));
    return response;
  });

  assert.equal(await twilioInboundMessageTime(message.sid, message.from), "2026-11-29T10:25:00.000Z");
  response = Response.json({ ...message, to: "+14155550121" });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
  response = Response.json({ ...message, date_created: null });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
  response = new Response(null, { status: 503 });
  assert.equal(await twilioInboundMessageTime(message.sid, message.from), null);
});

test("work alone cannot reveal an unrelated tenant in property-scoped account history",async t=>{
  const environment = {
    NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:1",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:"synthetic-public",
    SUPABASE_SERVICE_ROLE_KEY:"synthetic-service",
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key=>[key,process.env[key]]));
  Object.assign(process.env,environment);
  t.after(()=>{
    for (const [key,value] of Object.entries(previous)) {
      if (value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
  });
  const [property,suite,current,former,unrelated,lease,work] = Array.from({length:7},()=>randomUUID());
  const rows: Array<Record<string,unknown> & {data:Record<string,unknown>}> = [
    {id:property,kind:"location",title:"Test property",data:{}},
    {id:suite,kind:"unit",title:"Test suite",status:"active",location_id:property,customer_id:current,data:{}},
    {id:current,kind:"customer",title:"Current tenant",data:{}},
    {id:former,kind:"customer",title:"Former tenant",data:{emergency_contact:"Former fixture contact"}},
    {id:unrelated,kind:"customer",title:"Unrelated tenant",data:{emergency_contact:"Other fixture contact"}},
    {id:lease,kind:"occupancy",title:"Prior tenancy",status:"ended",parent_id:suite,location_id:property,customer_id:former,data:{}},
    {id:work,kind:"request",title:"Earlier repair",status:"resolved",location_id:property,customer_id:unrelated,data:{unit:suite}},
  ];
  t.mock.method(globalThis,"fetch",async (input:string | URL | Request)=>{
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin,environment.NEXT_PUBLIC_SUPABASE_URL);
    assert.equal(url.pathname,"/rest/v1/app_records");
    let matching = rows;
    for (const [column,expression] of url.searchParams) {
      if (["select","order","limit"].includes(column)) continue;
      const separator = expression.indexOf(".");
      const operator = expression.slice(0,separator);
      const expected = expression.slice(separator+1);
      const options = operator==="in" ? expected.slice(1,-1).split(",") : [expected];
      assert.ok(["eq","neq","in"].includes(operator),"Unexpected history fixture filter");
      matching = matching.filter(row=>{
        const value = column==="data->>unit" ? row.data.unit : row[column];
        return options.includes(String(value)) !== (operator==="neq");
      });
    }
    return Response.json(matching.slice(0,Number(url.searchParams.get("limit") ?? matching.length)));
  });

  const staff = {id:randomUUID(),name:"Scoped test staff",role:"staff" as const,active:true,location_id:property,customer_id:null};
  const history = await tenantAccount(staff,suite);
  assert.deepEqual(history.tenants.map(entry=>entry.id),[current,former]);
  assert.equal(history.work.find(row=>row.id===work)?.tenant,"");
  await assert.rejects(tenantAccount(staff,unrelated),{status:404});
  assert.equal((await tenantAccount(staff,current)).tenants[0]?.id,current);
  assert.equal((await tenantAccount(staff,former)).tenants[0]?.emergency,"Former fixture contact");
  for (const row of rows.filter(row=>row.id===suite || row.id===lease)) row.status = "archived";
  assert.deepEqual((await tenantAccount(staff,suite)).tenants.map(entry=>entry.id),[current,former]);
  assert.equal((await tenantAccount(staff,current)).tenants[0]?.id,current);
  assert.equal((await tenantAccount(staff,former)).tenants[0]?.id,former);
});

test("public request metadata uses the configured origin and sign-in requests no indexing", async () => {
  const request = await import("../app/request/page");
  const signIn = await import("../app/sign-in/page");
  const previous = process.env.APP_URL;
  try {
    process.env.APP_URL = "https://installation.example.test";
    const metadata = await request.generateMetadata();
    assert.match(String(metadata.title), /request maintenance/i);
    assert.match(String(metadata.description), /track/i);
    assert.equal(metadata.alternates?.canonical, "https://installation.example.test/request");
    delete process.env.APP_URL;
    assert.equal((await request.generateMetadata()).alternates?.canonical, undefined);
    assert.deepEqual(signIn.metadata.robots, {index:false,follow:false});
  } finally {
    if (previous === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previous;
  }
});
