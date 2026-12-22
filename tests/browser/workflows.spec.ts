import { test, expect, type Page } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { definition } from "../../lib/definition";
import type { AppRecord } from "../../lib/model";
import { localInput } from "../../lib/validation";

const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;vendor:string;ownerEmail:string;vendorEmail:string;guestEmail:string;managerEmail:string;
  otherEmail:string;password:string;unusedAt:string;unusedEnd:string;
};
const zone = "America/Los_Angeles";
const dialog = (page:Page) => page.getByRole("dialog");
const uniqueEmail = (prefix:string) => prefix+"-"+randomUUID().slice(0,8)+"@example.test";

const testWithGuest = test.extend<{guest:Page}>({
  guest: async ({browser,baseURL},runWithGuest) => {
    const page = await browser.newPage({baseURL,viewport:{width:1360,height:940}});
    try { await runWithGuest(page); }
    finally { await page.close(); }
  },
});

async function signIn(page:Page,email=fixture.ownerEmail) {
  await page.goto("/sign-in");
  await page.getByLabel("Email",{exact:true}).fill(email);
  await page.getByLabel("Password",{exact:true}).fill(fixture.password);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible({timeout:30000});
}
async function contact(page:Page,name:string,email:string) {
  await page.getByLabel("Name",{exact:true}).fill(name);
  await page.getByLabel("Email",{exact:true}).fill(email);
}
async function save(page:Page,button:string) {
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/record" &&
    response.request().method() === "POST");
  await dialog(page).getByRole("button",{name:button,exact:true}).click();
  const response = await request;
  expect(response.ok(),await response.text()).toBeTruthy();
  return await response.json() as AppRecord;
}
async function chooseRow(page:Page,type:string,title:string) {
  await page.getByTestId("nav-"+type).click();
  await page.locator(".table-record").filter({hasText:title}).click();
  await expect(dialog(page).getByRole("heading",{name:title,exact:true})).toBeVisible();
}
async function openLink(page:Page) {
  await dialog(page).getByRole("button",{name:"Customer tools",exact:true}).click();
  await dialog(page).getByRole("button",{name:"Create customer link",exact:true}).click();
  await expect(dialog(page).getByRole("link",{name:"Open customer link"})).toBeVisible();
  return await dialog(page).getByLabel("Customer link",{exact:true}).inputValue();
}
async function accept(page:Page,button:string) {
  await page.getByRole("button",{name:button,exact:true}).click();
  await page.getByLabel("Full name",{exact:true}).fill("Avery Test Guest");
  await page.getByLabel("I agree to the terms shown above.").check();
  await page.getByRole("button",{name:"Confirm acceptance",exact:true}).click();
  await expect(page.getByText("Accepted by Avery Test Guest.")).toBeVisible();
}
async function pay(page:Page,button:RegExp) {
  await page.getByRole("button",{name:button}).click();
  await expect(page.getByRole("heading",{name:"Local test checkout"})).toBeVisible();
  await page.getByRole("button",{name:"Complete test payment",exact:true}).click();
  await expect(page.getByText("Test payment recorded. No money was collected.")).toBeVisible();
}
function timeFields(page:Page) {
  return Promise.all([
    dialog(page).getByLabel("Starts at",{exact:true}).fill(localInput(fixture.unusedAt,zone)),
    dialog(page).getByLabel("Ends at",{exact:true}).fill(localInput(fixture.unusedEnd,zone)),
  ]);
}

test("operator workspace and public flow render on desktop and mobile",async ({page}) => {
  mkdirSync("artifacts",{recursive:true});
  const consoleErrors:string[]=[];
  page.on("pageerror",(error)=>consoleErrors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading",{name:definition.headline})).toBeVisible();
  await signIn(page);
  await expect(page.getByRole("navigation",{name:"Workspace navigation"})).toBeVisible();
  await page.screenshot({path:"artifacts/desktop-workspace.png",fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole("button",{name:"Open navigation"})).toBeVisible();
  await page.getByRole("button",{name:"Open navigation"}).click();
  await expect(page.getByRole("navigation",{name:"Workspace navigation"})).toBeVisible();
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("button",{name:"Overview",exact:true}).click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({path:"artifacts/mobile-workspace.png",fullPage:true});
  await page.goto("/request");
  await expect(page.getByRole("heading",{name:definition.intake[0].label,exact:true})).toBeVisible();
  if (definition.intake[0] && "catalog" in definition.intake[0]) {
    await expect(page.getByText("Loading availability…")).toHaveCount(0,{timeout:30000});
  }
  await page.screenshot({path:"artifacts/mobile-request.png",fullPage:true});
  expect(consoleErrors).toEqual([]);
});

test("basic CSV preview, repeatable imports, and export through operator API",async ({page}) => {
  await signIn(page);
  const csv = 'import_key,title,email,notes\nfixture_csv,"Import QA Contact",import-qa@example.test,"Test, with punctuation"';
  const preview = await page.request.post("/api/import",{data:{kind:"customer",csv,preview:true}});
  expect(preview.ok(),await preview.text()).toBeTruthy();
  const rows = await preview.json();
  expect(["ready","already imported"]).toContain(rows[0].status);
  await page.request.post("/api/import",{data:{kind:"customer",csv,preview:false}});
  const repeated = await page.request.post("/api/import",{data:{kind:"customer",csv,preview:false}});
  expect((await repeated.json())[0].status).toBe("already imported");
  const result = await page.request.get("/api/export?kind=customer");
  expect(result.ok()).toBeTruthy();
  expect(await result.text()).toContain("Import QA Contact");
});

test("property managers can operate only within their assigned location",async ({page})=>{
  await signIn(page,fixture.managerEmail);
  const workspace=await page.request.get("/api/workspace");
  expect(workspace.ok()).toBeTruthy();
  const {records,tenantChoices}=await workspace.json() as {records:AppRecord[];tenantChoices:{id:string;title:string}[]};
  expect(records.some(row=>row.id===fixture.ids.site)).toBeTruthy();
  expect(records.some(row=>row.id===fixture.ids.remote)).toBeFalsy();
  expect(tenantChoices.some(choice=>choice.id===fixture.ids.member)).toBeTruthy();
  expect(tenantChoices.some(choice=>choice.id===fixture.ids.other)).toBeFalsy();
  expect((await page.request.get("/api/record?id="+fixture.ids.remote)).status()).toBe(404);
  const local=records.find(row=>row.id===fixture.ids.site)!;
  expect((await page.request.post("/api/record",{data:{id:local.id,kind:local.kind,title:local.title,version:local.version}})).ok()).toBeTruthy();
  const exported=await page.request.get("/api/export?kind=location");
  expect(exported.ok()).toBeTruthy();
  expect(await exported.text()).not.toContain("North location");
  const range=new URLSearchParams({from:"2026-01-01",through:"2026-01-31",location:fixture.ids.remote});
  expect((await page.request.get("/api/business-report?"+range)).status()).toBe(403);
  expect((await page.request.post("/api/outbox/run",{data:{}})).status()).toBe(403);
  await page.getByRole("button",{name:"Team access",exact:true}).click();
  await expect(page.locator('select[name="role"] option')).toHaveText(["Staff","Vendor"]);
  await expect(page.locator('select[name="location"]')).toHaveValue(fixture.ids.site);
  const invitation={name:"Synthetic colleague",email:uniqueEmail("manager"),role:"staff"};
  expect((await page.request.post("/api/team",{data:{...invitation,location:fixture.ids.remote}})).status()).toBe(403);
  expect((await page.request.post("/api/team",{data:{...invitation,location:fixture.ids.site}})).status()).toBe(409);
});

testWithGuest("new requests and related work stay in their property context",async ({page,guest})=>{
  const incomplete=await guest.request.post("/api/intake",{data:{requestId:randomUUID(),mode:"ticket",offer:fixture.ids.offer,
    name:"Synthetic requester",email:uniqueEmail("blank"),data:{description:"   "}}});
  expect(incomplete.status()).toBe(400);
  const saved=await guest.request.post("/api/intake",{data:{requestId:randomUUID(),mode:"ticket",offer:fixture.ids.offer,
    name:"Synthetic requester",email:fixture.otherEmail,data:{description:"Check an outlet"}}});
  expect(saved.ok()).toBeTruthy();
  const {id}=await saved.json() as {id:string};
  await signIn(page,fixture.managerEmail);
  const records=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  const request=records.find(row=>row.id===id)!;
  expect(request.customer_id).not.toBe(fixture.ids.other);
  expect(records.find(row=>row.id===request.customer_id)?.location_id).toBe(fixture.ids.site);
  expect((await page.request.get("/api/maintenance/account?id="+fixture.ids.other)).status()).toBe(404);
  await signIn(page);
  const draft={kind:"request",title:"Synthetic approved request",status:"accepted",
    data:{location:fixture.ids.site,customer:fixture.ids.member,unit:fixture.ids.offer,description:"Check an outlet"}};
  const accepted=await page.request.post("/api/record",{data:draft});
  expect(accepted.ok()).toBeTruthy();
  const parent=await accepted.json() as AppRecord;
  const child={kind:"ticket",title:"Synthetic repair",status:"triaged",data:{request:parent.id}};
  expect((await page.request.post("/api/record",{data:{...child,data:{...child.data,location:fixture.ids.remote,unit:fixture.ids.otherUnit}}})).ok()).toBeFalsy();
  const linked=await page.request.post("/api/record",{data:child});
  expect(linked.ok()).toBeTruthy();
  const order=await linked.json() as AppRecord;
  expect(order).toMatchObject({parent_id:parent.id,location_id:parent.location_id,customer_id:parent.customer_id,data:{unit:fixture.ids.offer}});
  expect((await page.request.post("/api/record",{data:{kind:"work_cost",title:"Unrelated expense",data:{ticket:order.id,location:fixture.ids.remote}}})).ok()).toBeFalsy();
});

testWithGuest("customer links respect current record access",async ({page,guest})=>{
  await signIn(page);
  const created=await page.request.post("/api/record",{data:{kind:"ticket",title:"Synthetic customer link",status:"new",
    data:{customer:fixture.ids.member,location:fixture.ids.site,unit:fixture.ids.offer}}});
  expect(created.ok()).toBeTruthy();
  const row=await created.json() as AppRecord;
  const share=await page.request.post("/api/share",{data:{id:row.id}});
  expect(share.ok()).toBeTruthy();
  const token=(await share.json()).url.split("/").pop() as string;
  const get=()=>guest.request.get("/api/portal?token="+token);
  expect((await get()).ok()).toBeTruthy();
  expect((await guest.request.post("/api/portal",{data:{token,command:"message",text:"Synthetic update"}})).ok()).toBeTruthy();
  expect((await guest.request.post("/api/maintenance/preferences",{data:{token,enabled:true}})).ok()).toBeTruthy();

  const change=await page.request.post("/api/record",{data:{id:row.id,kind:"ticket",title:row.title,version:row.version,
    data:{customer:fixture.ids.other}}});
  expect(change.ok()).toBeTruthy();
  expect((await get()).status()).toBe(404);
  expect((await guest.request.post("/api/portal",{data:{token,command:"cancel"}})).status()).toBe(404);
  expect((await guest.request.post("/api/maintenance/preferences",{data:{token,enabled:true}})).status()).toBe(404);
  const fresh=await page.request.post("/api/share",{data:{id:row.id}});
  expect(fresh.ok()).toBeTruthy();
  const freshToken=(await fresh.json()).url.split("/").pop();
  const freshView=await guest.request.get("/api/portal?token="+freshToken);
  expect(freshView.ok()).toBeTruthy();
  expect(await freshView.json()).toMatchObject({optionalReminders:false});
  const updated=await change.json() as AppRecord;
  const cleared=await page.request.post("/api/record",{data:{id:updated.id,kind:updated.kind,title:updated.title,
    version:updated.version,data:{customer:null}}});
  expect(cleared.ok()).toBeTruthy();
  expect(await cleared.json()).toMatchObject({customer_id:null});
  expect((await guest.request.get("/api/portal?token="+freshToken)).status()).toBe(404);
  await signIn(page,fixture.otherEmail);
  expect((await page.request.post("/api/share",{data:{id:row.id}})).status()).toBe(403);
});

testWithGuest("intake retries share one receipt and one notification set",async ({page,guest})=>{
  const {admin,must}=await import("../../lib/database");
  const db=admin();
  const property=must(await db.from("app_records").select("data").eq("id",fixture.ids.site).single())!;
  must(await db.from("app_records").update({data:{...property.data,email:"synthetic-alert@example.test",after_hours_email:"synthetic-alert@example.test"}}).eq("id",fixture.ids.site));
  const request={requestId:randomUUID(),mode:"ticket",offer:fixture.ids.offer,
    name:"Synthetic repeat requester",email:uniqueEmail("repeat"),data:{description:"Check the light switch",priority:"Urgent"}};
  try {
    const replies=await Promise.all([guest.request.post("/api/intake",{data:request}),guest.request.post("/api/intake",{data:request})]);
    expect(replies.every(reply=>reply.ok())).toBeTruthy();
    const [first,second]=await Promise.all(replies.map(reply=>reply.json()));
    expect(first).toEqual(second);
    const retry=await guest.request.post("/api/intake",{data:request});
    expect(await retry.json()).toEqual(first);
    const grants=must(await db.from("app_portal_links").select("record_id").eq("record_id",first.id));
    expect(grants).toHaveLength(2); // Receipt and the one queued notification.
    expect(must(await db.from("app_messages").select("id").eq("record_id",first.id))).toHaveLength(2);
    await signIn(page);
    const row=must(await db.from("app_records").select("*").eq("id",first.id).single()) as AppRecord;
    expect((await page.request.post("/api/record",{data:{id:row.id,kind:row.kind,title:row.title,
      version:row.version,data:{priority:"Emergency"}}})).ok()).toBeTruthy();
    expect((await guest.request.post("/api/intake",{data:request})).ok()).toBeTruthy();
    expect(must(await db.from("app_messages").select("id").eq("record_id",first.id))).toHaveLength(2);
  }finally{
    must(await db.from("app_records").update({data:property.data}).eq("id",fixture.ids.site));
  }
});

test("delayed customer and assignment notices follow current recipients",async ({page})=>{
  const {admin,must}=await import("../../lib/database");
  const db=admin();
  await signIn(page);
  const response=await page.request.post("/api/record",{data:{kind:"ticket",title:"Synthetic notice",status:"new",
    data:{location:fixture.ids.remote,customer:fixture.ids.other,assignee:fixture.vendor}}});
  expect(response.ok()).toBeTruthy();
  const row=await response.json() as AppRecord;
  expect((await page.request.post("/api/message",{data:{id:row.id,channel:"email",subject:"Synthetic notice",body:"Synthetic update",link:false}})).ok()).toBeTruthy();
  expect((await page.request.post("/api/record",{data:{id:row.id,kind:row.kind,title:row.title,version:row.version,
    data:{location:fixture.ids.site,customer:fixture.ids.member,assignee:null}}})).ok()).toBeTruthy();
  const jobs=must(await db.from("app_messages").select("status,assignment_profile").eq("record_id",row.id))??[];
  expect(jobs).toHaveLength(3); // Status, manual email, assignment.
  expect(jobs.every(job=>job.status==="suppressed")).toBeTruthy();
  expect((await page.request.post("/api/message",{data:{id:row.id,channel:"email",subject:"Current notice",body:"Synthetic update",link:true}})).ok()).toBeTruthy();
  const current=must(await db.from("app_messages").select("status,recipient").eq("record_id",row.id).eq("subject","Current notice").single());
  expect(current).toMatchObject({status:"queued",recipient:fixture.guestEmail});
  await signIn(page,fixture.managerEmail);
  const details=await page.request.get("/api/record?id="+row.id);
  expect(details.ok()).toBeTruthy();
  expect((await details.json()).messages.map((job:{subject:string})=>job.subject)).toEqual(["Current notice"]);
});

test("availability errors can be retried without losing the request draft",async ({page})=>{
  let attempts=0;
  await page.route("**/api/public",async route=>{
    if(++attempts===1)await route.fulfill({status:503,json:{error:"Availability could not be loaded."}});
    else await route.continue();
  });
  await page.goto("/request");
  await expect(page.locator(".notice.error")).toBeVisible();
  await expect(page.getByText("Loading availability…")).toHaveCount(0);
  await contact(page,"Synthetic requester",uniqueEmail("retry"));
  await page.getByLabel("What needs attention").fill("Synthetic issue");
  await page.getByRole("button",{name:"Retry",exact:true}).click();
  await expect(page.getByRole("radio",{name:/Suite 204/})).toBeVisible();
  await expect(page.getByLabel("Name",{exact:true})).toHaveValue("Synthetic requester");
  await expect(page.getByLabel("What needs attention")).toHaveValue("Synthetic issue");
  await expect(page.getByLabel("What needs attention")).toHaveAttribute("required","");
});

test("retired property work types refresh the catalog without losing other answers",async ({page})=>{
  let reads=0;
  await page.route("**/api/public",async route=>{
    const response=await route.fetch();
    const payload=await response.json();
    ++reads;
    for(const offer of payload.catalog.ticket)if(offer.id===fixture.ids.offer)offer.detail.work_types=reads===1?["Synthetic retired type"]:[];
    await route.fulfill({response,json:payload});
  });
  await page.goto("/request");
  await page.getByRole("radio",{name:/Suite 204/}).check();
  await page.getByLabel("Work type").selectOption("Synthetic retired type");
  await contact(page,"Synthetic work-type requester",uniqueEmail("retired"));
  await page.getByLabel("What needs attention").fill("Check the switch.");
  await page.getByRole("button",{name:"Submit maintenance request"}).click();
  await expect(page.getByLabel("Work type")).toHaveCount(0);
  await expect(page.getByRole("radio",{name:/Suite 204/})).toBeChecked();
  await expect(page.getByLabel("Name",{exact:true})).toHaveValue("Synthetic work-type requester");
  await expect(page.getByLabel("What needs attention")).toHaveValue("Check the switch.");
  expect(reads).toBeGreaterThan(1);
  await page.getByRole("button",{name:"Submit maintenance request"}).click();
  await expect(page).toHaveURL(/\/portal\//);
});

test("deep links fetch omitted work and sign-out failures permit retry",async ({page})=>{
  await signIn(page);
  const sessionCookies=(await page.context().cookies()).filter(cookie=>cookie.name.includes("auth-token"));
  expect(sessionCookies.length).toBeGreaterThan(0);
  expect(sessionCookies.every(cookie=>cookie.httpOnly&&cookie.sameSite==="Lax")).toBeTruthy();
  await page.route("**/api/workspace",async route=>{
    const response=await route.fetch();
    const payload=await response.json();
    await route.fulfill({response,json:{...payload,records:payload.records.filter((row:AppRecord)=>row.id!==fixture.ids.primary)}});
  });
  await page.goto("/workspace?record="+fixture.ids.primary);
  await expect(dialog(page).getByRole("heading",{name:"Suite temperature check"})).toBeVisible();
  await page.unroute("**/api/workspace");
  await page.goto("/workspace?record="+randomUUID());
  await expect(page.locator(".notice.error")).toHaveText(/linked record is unavailable/i);
  await page.route("**/api/auth",route=>route.fulfill({status:503,json:{error:"Synthetic outage"}}),{times:1});
  await page.getByRole("button",{name:"Sign out"}).click();
  await expect(page.locator(".notice.error")).toHaveText(/could not sign out/i);
  await page.getByRole("button",{name:"Sign out"}).click();
  await expect(page).toHaveURL(/\/sign-in/);
  expect((await page.request.get("/api/workspace")).status()).toBe(401);
});

testWithGuest("category workflow from public form to a persisted outcome",async ({page,guest}) => {
  const email = uniqueEmail("public");
  const slug:string = definition.slug;
  if (slug === "venue-booking") {
    await guest.goto("/request?mode=inquiry");
    await contact(guest,"Avery Event",email);
    await guest.getByLabel("Starts at",{exact:true}).fill(localInput(fixture.unusedAt,zone));
    await guest.getByLabel("Ends at",{exact:true}).fill(localInput(fixture.unusedEnd,zone));
    await guest.getByLabel("Occasion",{exact:true}).fill("Team appreciation");
    await guest.getByRole("button",{name:"Send inquiry",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await expect(guest.getByRole("heading",{name:"Inquiry from Avery Event"})).toBeVisible();

    await signIn(page);
    await chooseRow(page,"inquiry","Inquiry from Avery Event");
    await dialog(page).getByRole("button",{name:"Create event from inquiry",exact:false}).click();
    await dialog(page).getByLabel("Name",{exact:true}).fill("Avery private dinner");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("proposed");
    await dialog(page).getByLabel("Garden Room",{exact:true}).check();
    await dialog(page).getByLabel("Total",{exact:true}).fill("1600");
    await dialog(page).getByLabel("Deposit",{exact:true}).fill("350");
    await dialog(page).getByLabel("Proposal and contract terms",{exact:true}).fill("Please confirm the date and deposit.");
    const event = await save(page,"Create event");
    await guest.goto(await openLink(page));
    await accept(guest,"Accept proposal");
    await pay(guest,/^Pay deposit/);
    await page.goto("/workspace?record="+event.id);
    await expect(dialog(page).getByLabel("Status",{exact:true})).toHaveValue("accepted");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("confirmed");
    const outcome = await save(page,"Save changes");
    expect(outcome.status).toBe("confirmed");
    expect(outcome.data.paid_cents).toBe(35000);
    await page.goto("/workspace/print?id="+event.id);
    await expect(page.getByRole("heading",{name:"Avery private dinner"})).toBeVisible();
    await expect(page.getByText(/Banquet event order/)).toBeVisible();
    return;
  }
  if (slug === "home-service-ops") {
    await guest.goto("/request?mode=request");
    await contact(guest,"Avery Home",email);
    await guest.getByLabel("Service address",{exact:true}).fill("77 Demo Service Lane");
    await guest.getByLabel("What needs to be done",{exact:true}).fill("Inspect the filter and thermostat.");
    await guest.getByRole("button",{name:"Send request",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await signIn(page);
    await chooseRow(page,"request","Service request from Avery Home");
    await dialog(page).getByRole("button",{name:"Draft an estimate",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("sent");
    await dialog(page).getByLabel("Total",{exact:true}).fill("140");
    const estimate = await save(page,"Create estimate");
    await guest.goto(await openLink(page));
    await accept(guest,"Accept estimate");
    await page.goto("/workspace?record="+estimate.id);
    await dialog(page).getByRole("button",{name:"Schedule a job",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("scheduled");
    await dialog(page).getByLabel("Riley Chen",{exact:true}).check();
    await timeFields(page);
    const job = await save(page,"Create job");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("completed");
    await dialog(page).getByLabel("Work performed",{exact:true}).fill("Replaced filter and verified thermostat.");
    await save(page,"Save changes");
    await dialog(page).getByRole("button",{name:"Create invoice",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("open");
    const invoice = await save(page,"Create invoice");
    expect(invoice.parent_id).toBe(job.id);
    await guest.goto(await openLink(page));
    await pay(guest,/^Pay invoice/);
    await expect(guest.getByRole("main").getByText("Paid",{exact:true}).first()).toBeVisible();
    return;
  }
  if (slug === "tenant-maintenance") {
    await guest.goto("/request");
    await guest.getByRole("radio",{name:/Suite 204/}).check();
    await contact(guest,"Avery Tenant",email);
    await guest.getByLabel("What needs attention",{exact:true}).fill("The door won’t latch.");
    await guest.getByLabel("Photo (optional)",{exact:true}).setInputFiles("public/cyber-genie.png");
    const receipt=guest.waitForResponse(response=>new URL(response.url()).pathname==="/api/intake"&&response.request().method()==="POST");
    await guest.getByRole("button",{name:"Submit maintenance request",exact:true}).click();
    const savedResponse=await receipt;
    expect(savedResponse.ok()).toBeTruthy();
    const submitted=await savedResponse.json() as {id:string};
    await expect(guest).toHaveURL(/\/portal\//);
    const portal = guest.url();
    const title = "Maintenance request · Suite 204 · Executive office";
    await signIn(page);
    await page.getByTestId("nav-request").click();
    await page.getByRole("button",{name:title+" Avery Tenant",exact:true}).click();
    await expect(dialog(page).getByRole("heading",{name:title,exact:true})).toBeVisible();
    await dialog(page).getByRole("button",{name:"Activity",exact:true}).click();
    await expect(dialog(page).getByRole("link",{name:"cyber-genie.png"})).toBeVisible();
    await page.screenshot({path:"artifacts/request-activity.png",animations:"disabled",fullPage:true});
    await dialog(page).getByRole("button",{name:"Details",exact:true}).click();
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("triaged");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("accepted");
    const intake=await save(page,"Save changes");
    expect(intake.id).toBe(submitted.id);
    await dialog(page).getByRole("button",{name:"Create linked work order"}).click();
    const createdOrder = await save(page,"Create work order");
    await page.goto("/workspace?record="+createdOrder.id);
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("awaiting_approval");
    await dialog(page).getByLabel("Requested approval amount",{exact:true}).fill("95");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("approved");
    await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("scheduled");
    await dialog(page).getByLabel("Assigned team member",{exact:true}).selectOption({label:"Sam Rivera"});
    await timeFields(page);
    const ticket = await save(page,"Save changes");
    expect(Date.parse(String(ticket.data.resolution_due_at)) - Date.parse(intake.created_at)).toBe(72 * 3600000);
    await expect(dialog(page).getByText("Scheduled",{exact:true}).first()).toBeVisible();
    await page.screenshot({path:"artifacts/scheduled-work-order.png",animations:"disabled",fullPage:true});
    const vendorContext = await page.context().browser()!.newContext({baseURL:process.env.APP_URL});
    const vendor = await vendorContext.newPage();
    try {
      await signIn(vendor,fixture.vendorEmail);
      const denied = await vendor.request.get("/api/record?id="+fixture.ids.otherRecord);
      expect(denied.status()).toBe(404);
      await vendor.goto("/workspace?record="+ticket.id);
      await dialog(vendor).getByLabel("Status",{exact:true}).selectOption("completed");
      await dialog(vendor).getByLabel("Work completed",{exact:true}).fill("Door closer adjusted.");
      const done = await save(vendor,"Save changes");
      expect(done.data.internal_notes).toBeUndefined();
    } finally { await vendorContext.close(); }
    await guest.goto(portal);
    await expect(guest.getByText("Door closer adjusted.",{exact:true})).toBeVisible();
    await guest.screenshot({path:"artifacts/tenant-completion.png",animations:"disabled",fullPage:true});
    return;
  }
  if (slug === "tour-booking") {
    await guest.goto("/request");
    await guest.getByRole("radio",{name:/Evening Harbor Kayak/}).check();
    await contact(guest,"Avery Kayaker",email);
    await guest.getByRole("button",{name:"Reserve places",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await guest.getByRole("button",{name:"Sign waiver",exact:true}).click();
    await guest.getByLabel("Full name",{exact:true}).fill("Avery Kayaker");
    await guest.getByLabel("I agree to the terms shown above.").check();
    await guest.getByRole("button",{name:"Submit signed waiver",exact:true}).click();
    await expect(guest.getByText("Waiver recorded.",{exact:true})).toBeVisible();
    await pay(guest,/^Pay for booking/);
    const unavailable = await guest.request.post("/api/intake",{data:{requestId:randomUUID(),mode:"reservation",
      offer:fixture.ids.offer, name:"Competing guest",email:uniqueEmail("competition"),data:{quantity:1}}});
    expect(unavailable.status()).toBe(409);
    expect((await unavailable.json()).code).toBe("CAPACITY");
    await signIn(page);
    await chooseRow(page,"reservation","Booking · Evening Harbor Kayak");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("checked_in");
    const booking = await save(page,"Save changes");
    expect(booking.status).toBe("checked_in");
    await page.goto("/workspace/print?id="+fixture.ids.offer);
    await expect(page.getByRole("heading",{name:"Guest manifest"})).toBeVisible();
    await expect(page.getByText("Signed",{exact:true})).toBeVisible();
    return;
  }
  if (slug === "studio-booking") {
    await guest.goto("/request?mode=plan");
    await guest.getByRole("radio",{name:/Foundations Membership/}).check();
    await contact(guest,"Avery Member",email);
    await guest.getByRole("button",{name:"Choose this plan",exact:true}).click();
    await expect(guest).toHaveURL(/\/portal\//);
    await pay(guest,/^Buy membership or pack/);
    await guest.getByRole("link",{name:"Book with this pass",exact:true}).click();
    await guest.getByRole("radio",{name:/Evening Flow/}).check();
    await contact(guest,"Avery Member",email);
    await guest.getByRole("button",{name:"Request a spot",exact:true}).click();
    await expect(guest.getByText(/on the waitlist/)).toBeVisible();
    await signIn(page);
    await chooseRow(page,"enrollment","Existing Evening Flow enrollment");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("cancelled");
    await save(page,"Save changes");
    await dialog(page).getByRole("button",{name:"Close record",exact:true}).click();
    await chooseRow(page,"enrollment","Enrollment · Evening Flow");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("reserved");
    const reserved = await save(page,"Save changes");
    await dialog(page).getByLabel("Status",{exact:true}).selectOption("checked_in");
    await save(page,"Save changes");
    await page.goto("/workspace?record="+reserved.data.pass);
    await expect(dialog(page).getByText(/1 class credits used.*4 remaining/)).toBeVisible();
    return;
  }
  throw new Error("Unknown application workflow");
});

test("property deadlines support manual targets and an overdue queue",async ({page}) => {
  await signIn(page);
  await page.getByTestId("nav-ticket").click();
  await page.getByLabel("Filter by target").selectOption("overdue");
  const overdue = page.getByRole("row").filter({hasText:"Door closer replacement"});
  await expect(overdue.getByText("Overdue",{exact:true})).toBeVisible();
  await expect(overdue.getByText(/End of day/)).toBeVisible();
  await expect(page.locator(".table-record").filter({hasText:"Suite temperature check"})).toHaveCount(0);
  await page.screenshot({path:"artifacts/overdue-work-orders.png",animations:"disabled",fullPage:true});
  await page.getByLabel("Filter by target").selectOption("due_soon");
  await expect(page.locator(".table-record").filter({hasText:"Suite temperature check"})).toBeVisible();
});

test("signed webhook boundary and local outbox reject unauthorized calls",async ({page}) => {
  const badPayment = await page.request.post("/api/webhooks/stripe",{data:{id:"fixture"}});
  expect(badPayment.status()).toBe(400);
  const badText = await page.request.post("/api/webhooks/twilio/sms",{form:{MessageSid:"fixture"}});
  expect(badText.status()).toBe(400);
  expect((await page.request.get("/api/cron")).status()).toBe(401);
  await signIn(page);
  const processed = await page.request.post("/api/outbox/run",{data:{}});
  expect(processed.ok(),await processed.text()).toBeTruthy();
  expect((await processed.json()).claimed).toBeGreaterThan(0);
});


test("property triage opens a property queue",async ({page}) => {
  await signIn(page);
  await page.getByRole("button",{name:"Property triage",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Property triage",exact:true})).toBeVisible();
  const queue=page.getByRole("button",{name:/Emergencies/}).first();
  await queue.click();
  await expect(queue).toHaveAttribute("aria-pressed","true");
  await expect(page.getByRole("heading",{name:"Emergencies",exact:true})).toBeVisible();
  await page.screenshot({path:"artifacts/property-triage.png",fullPage:true});
});

test("staff can run and export an operational report",async ({page})=>{
  await signIn(page);
  await page.getByRole("navigation",{name:"Workspace navigation"}).getByRole("button",{name:"Reports",exact:true}).click();
  const start=new Date(Date.now()-86400000).toISOString().slice(0,10);
  const through=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
  await page.getByLabel("From",{exact:true}).fill(start);
  await page.getByLabel("Through",{exact:true}).fill(through);
  const response=page.waitForResponse(row=>new URL(row.url()).pathname==="/api/business-report");
  await page.getByRole("button",{name:"Run report",exact:true}).click();
  const result=await response;
  expect(result.ok(),await result.text()).toBeTruthy();
  const report=await result.json() as {metrics:{label:string;value:number}[]};
  expect(report.metrics.length).toBeGreaterThan(1);
  await expect(page.getByText(report.metrics[0].label,{exact:true})).toBeVisible();
  const download=page.waitForEvent("download");
  await page.getByRole("button",{name:"Download CSV",exact:true}).click();
  expect((await download).suggestedFilename()).toBe("business-report.csv");
  await page.screenshot({path:"artifacts/operations-report.png",animations:"disabled",fullPage:true});
});

testWithGuest("property form validates required answers and a stopped timer posts one cost",async ({page,guest})=>{
  await signIn(page);
  const records=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  const property=records.find(row=>row.id===fixture.ids.site)!;
  const edited=await page.request.post("/api/record",{data:{id:property.id,kind:"location",title:property.title,version:property.version,
    data:{request_questions:"Access contact | Text | Required",completion_questions:"Power restored | Yes/No | Required",labor_rate:"75"}}});
  expect(edited.ok(),await edited.text()).toBeTruthy();
  await guest.goto("/request");
  await guest.getByRole("radio",{name:/Suite 204/}).check();
  await expect(guest.getByLabel("Access contact",{exact:true})).toBeVisible();
  await guest.screenshot({path:"artifacts/property-questionnaire.png",animations:"disabled",fullPage:true});
  const schema=(await (await guest.request.get("/api/public")).json()).catalog.ticket.find((row:{id:string})=>row.id===fixture.ids.offer).detail.request_schema;
  const form={requestId:randomUUID(),mode:"ticket",offer:fixture.ids.offer,name:"Avery Property Test",email:uniqueEmail("property"),
    data:{description:"Synthetic property intake test",request_schema:schema,request_answers:{}}};
  const missing=await guest.request.post("/api/intake",{data:form});
  expect(missing.status()).toBe(400);
  Object.assign(form.data,{request_answers:{q0:"Office desk"}});
  const valid=await guest.request.post("/api/intake",{data:form});
  expect(valid.ok(),await valid.text()).toBeTruthy();
  const {id}=await valid.json();
  await page.goto("/workspace?record="+id);
  await expect(dialog(page).getByText("Office desk",{exact:true})).toBeVisible();
  const timer={id:fixture.ids.primary,request:randomUUID(),action:"start"};
  const began=await page.request.post("/api/maintenance/clock",{data:timer});
  expect(began.ok(),await began.text()).toBeTruthy();
  const completed=await Promise.all([1,2].map(()=>page.request.post("/api/maintenance/clock",{data:{...timer,action:"stop"}})));
  for(const response of completed) {
    expect(response.ok(),await response.text()).toBeTruthy();
    expect((await response.json()).stopped_at).toBeTruthy();
  }
  const after=(await (await page.request.get("/api/workspace")).json()).records as AppRecord[];
  expect(after.filter(row=>row.kind==="work_cost"&&row.parent_id===fixture.ids.primary&&row.status==="posted")).toHaveLength(1);
});

testWithGuest("labor settles on assignment loss and the worker can start new work",async ({page,guest})=>{
  const {admin,must}=await import("../../lib/database");
  const db=admin();
  await signIn(page);
  async function order(title:string,helper=false) {
    const result=await page.request.post("/api/record",{data:{kind:"ticket",title,status:"new",
      data:{location:fixture.ids.site,unit:fixture.ids.offer,...(helper?{helpers:[fixture.vendor]}:{assignee:fixture.vendor})}}});
    expect(result.ok()).toBeTruthy();
    return await result.json() as AppRecord;
  }
  const first=await order("Synthetic assigned labor");
  const second=await order("Synthetic helper labor",true);
  await signIn(guest,fixture.vendorEmail);
  const timer={id:first.id,request:randomUUID(),action:"start"};
  expect((await guest.request.post("/api/maintenance/clock",{data:timer})).ok()).toBeTruthy();
  expect((await page.request.post("/api/record",{data:{id:first.id,kind:first.kind,title:first.title,version:first.version,data:{assignee:null}}})).ok()).toBeTruthy();
  expect((await guest.request.get("/api/record?id="+first.id)).status()).toBe(404);
  expect((await guest.request.post("/api/maintenance/clock",{data:{...timer,action:"stop"}})).status()).toBe(404);
  const another={id:second.id,request:randomUUID(),action:"start"};
  expect((await guest.request.post("/api/maintenance/clock",{data:another})).ok()).toBeTruthy();
  expect((await page.request.post("/api/record",{data:{id:second.id,kind:second.kind,title:second.title,version:second.version,data:{helpers:[]}}})).ok()).toBeTruthy();
  const stopped=must(await db.from("app_maintenance_timers").select("stopped_at,cost_id").in("id",[timer.request,another.request]))??[];
  expect(stopped).toHaveLength(2);
  expect(stopped.every(item=>item.stopped_at&&item.cost_id)).toBeTruthy();
  const costs=must(await db.from("app_records").select("id,location_id").in("id",stopped.map(item=>item.cost_id)))??[];
  expect(costs).toHaveLength(2);
  expect(costs.every(cost=>cost.location_id===fixture.ids.site)).toBeTruthy();
  const workspace=await guest.request.get("/api/workspace");
  const visible=(await workspace.json()).records as AppRecord[];
  expect(visible.some(row=>costs.some(cost=>cost.id===row.id))).toBeFalsy();
  expect((await guest.request.get("/api/record?id="+costs[0].id)).status()).toBe(404);
});

test("a procedure requires its own photo evidence and preserves the saved template",async ({page})=>{
  await signIn(page);
  const created=await page.request.post("/api/record",{data:{kind:"procedure",title:"Synthetic closer procedure",
    data:{location:fixture.ids.site,procedure_steps:"Confirm fitting | Checkbox | Required\nPhoto of closer | Photo | Required"}}});
  expect(created.ok(),await created.text()).toBeTruthy();
  const template=await created.json() as AppRecord;
  const date=localInput(fixture.unusedAt,zone);
  const visit=await page.request.post("/api/record",{data:{kind:"ticket",title:"Synthetic procedure order",status:"scheduled",
    data:{location:fixture.ids.site,procedure:template.id,starts_at:date,ends_at:localInput(fixture.unusedEnd,zone)}}});
  expect(visit.ok(),await visit.text()).toBeTruthy();
  const item=await visit.json() as AppRecord;
  const form={id:item.id,kind:"ticket",title:item.title,status:"completed",version:item.version,
    data:{procedure_results:JSON.stringify(["Done",""]),completion_answers:{q0:"Yes"}}};
  const blocked=await page.request.post("/api/record",{data:form});
  expect(blocked.status()).toBe(409);
  const upload=await page.request.post("/api/file",{multipart:{id:item.id,step:"1",file:{
    name:"test-photo.png",mimeType:"image/png",buffer:readFileSync("public/cyber-genie.png"),
  }}});
  expect(upload.ok(),await upload.text()).toBeTruthy();
  const changed=await page.request.post("/api/record",{data:{id:template.id,kind:template.kind,title:template.title,version:template.version,
    data:{procedure_steps:"Replacement template | Text | Required"}}});
  expect(changed.ok(),await changed.text()).toBeTruthy();
  const completed=await page.request.post("/api/record",{data:form});
  expect(completed.ok(),await completed.text()).toBeTruthy();
  const closed=await completed.json() as AppRecord;
  expect(closed.data.procedure_snapshot).toContain("Photo of closer");
  await page.goto("/workspace?record="+item.id);
  await expect(dialog(page).getByRole("heading",{name:"Procedure checklist",exact:true})).toBeVisible();
  await expect(dialog(page).getByRole("link",{name:"test-photo.png"})).toBeVisible();
  await page.screenshot({path:"artifacts/procedure-evidence.png",animations:"disabled",fullPage:true});
});

test("report totals include older backlog and only posted costs with drill-down",async ({page})=>{
  const {admin,must}=await import("../../lib/database");
  const db=admin();
  const put=async (row:Record<string,unknown>)=>{
    const saved=must(await db.from("app_records").insert(row).select("id").single());
    if(!saved)throw new Error("Synthetic record was not saved.");
    return saved.id as string;
  };
  const now=new Date(),stamp=now.toISOString();
  const today=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"}).format(now);
  const earlier=new Date(now.getTime()-30*86400000).toISOString();
  const property=await put({kind:"location",title:"Bayview Properties",status:"active",data:{timezone:zone}});
  const request={kind:"request",location_id:property,customer_id:fixture.ids.member,created_at:earlier};
  const priority="Urgent";
  const backlog=await put({...request,title:"Older unresolved lobby access",status:"accepted",data:{priority}});
  const earlyDue=new Date(now.getTime()-3*86400000).toISOString().slice(0,10);
  await put({...request,title:"Resolved on time",status:"resolved",data:{priority,completed_at:stamp,due_on:today,timezone:zone}});
  await put({...request,title:"Resolved after target",status:"resolved",data:{priority,completed_at:stamp,due_on:earlyDue,timezone:zone}});
  await put({...request,title:"Resolved without a timestamp target",status:"resolved",data:{priority,completed_at:stamp}});
  const order=await put({kind:"ticket",title:"Reopened mechanical repair",status:"in_progress",location_id:property,
    created_at:earlier,updated_at:earlier,data:{priority}});
  must(await db.from("app_events").insert({type:"status_changed",record_id:order,detail:{from:"completed",to:"in_progress"}}));
  const cost={kind:"work_cost",location_id:property,parent_id:order};
  await put({...cost,title:"Posted mechanical labor",status:"posted",amount_cents:7500,
    starts_at:stamp,ends_at:new Date(now.getTime()+50*60000).toISOString(),data:{cost_type:"Labor"}});
  await put({...cost,title:"Draft vendor quote",status:"draft",amount_cents:9200,data:{cost_type:"Vendor"}});
  await put({...cost,title:"Voided receipt",status:"void",amount_cents:5100,data:{cost_type:"Materials"}});
  await signIn(page);
  const response=await page.request.get("/api/business-report?"+new URLSearchParams({from:today,through:today,location:property,detail:priority}));
  expect(response.ok(),await response.text()).toBeTruthy();
  const report=await response.json();
  const totals=Object.fromEntries(report.metrics.map(({key,value}:{key:string;value:number})=>[key,value]));
  expect(totals).toMatchObject({backlog:1,opened:0,met:1,missed:1,unknown:1,reopened:1,labor:50,cost:7500});
  expect(report.rows).toEqual(expect.arrayContaining([expect.objectContaining({id:backlog,values:{backlog:1}})]));
  expect(report.trend).toEqual([{date:today,opened:0,completed:0,labor:50,cost:7500}]);
  await page.getByRole("button",{name:"Reports",exact:true}).click();
  await page.getByLabel("Location").selectOption(property);
  await page.getByLabel("Priority").selectOption(priority);
  await page.getByRole("button",{name:"Run report",exact:true}).click();
  await page.getByRole("button",{name:"Posted costs",exact:true}).click();
  await expect(page.getByRole("button",{name:/Posted mechanical labor/})).toBeVisible();
  await expect(page.getByText("Draft vendor quote",{exact:true})).toHaveCount(0);
  await page.getByText("Daily completion and cost trends",{exact:true}).click();
  await page.screenshot({path:"artifacts/operations-report.png",animations:"disabled",fullPage:true});
  await page.getByRole("button",{name:/Posted mechanical labor/}).click();
  await expect(dialog(page).getByRole("heading",{name:"Posted mechanical labor",exact:true})).toBeVisible();
});

testWithGuest("suite account combines prior tenancies and posted charges within property scope",async ({page,guest})=>{
  const {admin,must}=await import("../../lib/database");
  const db=admin();
  const put=async (row:Record<string,unknown>)=>{
    const saved=must(await db.from("app_records").insert(row).select("id").single());
    if(!saved)throw new Error("Synthetic record was not saved.");
    return saved.id as string;
  };
  const site=fixture.ids.site,unit=fixture.ids.offer;
  const prior=await put({kind:"customer",title:"Morgan Design Office",status:"active",
    data:{emergency_contact:"Taylor Nguyen",emergency_phone:"+14155550123",insurance_ends:"2027-05-30",billing_reference:"AR-42"}});
  const lease=await put({kind:"occupancy",title:"Morgan Design tenancy",status:"ended",customer_id:prior,parent_id:unit,location_id:site,
    data:{move_in:"2024-03-01",move_out:"2025-09-30",lease_reference:"L-204A",invoice_reference:"EXT-1104",
      account_balance:12500,balance_date:"2025-09-30"}});
  const order=await put({kind:"ticket",title:"Prior tenant door repair",status:"closed",customer_id:prior,location_id:site,
    data:{unit,billable:true,approved_amount_cents:9500}});
  await put({kind:"work_cost",title:"Door repair materials",status:"posted",location_id:site,parent_id:order,amount_cents:8500});
  await put({kind:"work_cost",title:"Voided repair cost",status:"void",location_id:site,parent_id:order,amount_cents:9600});
  await signIn(page,"staff@example.test");
  const account=await page.request.get("/api/maintenance/account?id="+unit);
  expect(account.ok(),await account.text()).toBeTruthy();
  expect(await account.json()).toMatchObject({
    tenants:expect.arrayContaining([expect.objectContaining({name:"Morgan Design Office",emergency:"Taylor Nguyen"})]),
    occupancy:[expect.objectContaining({id:lease,invoice:"EXT-1104",balance:12500})],
    work:expect.arrayContaining([expect.objectContaining({id:order,billback:8500})]),
  });
  expect((await page.request.get("/api/maintenance/account?id="+fixture.ids.otherUnit)).status()).toBe(404);
  await page.goto("/workspace?record="+unit);
  await dialog(page).getByRole("button",{name:"View account history",exact:true}).click();
  const repair=dialog(page).getByRole("button",{name:/^Prior tenant door repair Morgan Design Office/});
  await expect(repair).toBeVisible();
  await expect(repair.getByText("Posted bill-back $85.00 · Approved $95.00",{exact:true})).toBeVisible();
  await dialog(page).getByRole("heading",{name:"Account history",exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:"artifacts/tenant-account-history.png",animations:"disabled",fullPage:true});
  await signIn(guest,fixture.vendorEmail);
  expect((await guest.request.get("/api/maintenance/account?id="+unit)).status()).toBe(403);
});

testWithGuest("property closeout is an authenticated sign-off on an identifiable version of completed work",async ({page,guest})=>{
  await signIn(page);
  async function put(draft:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:draft});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const property=await put({kind:"location",title:"West Annex",status:"active",data:{timezone:zone}});
  const asset=await put({kind:"asset",title:"West Annex air handler",status:"active",data:{location:property.id,serial:"HVAC-WA-003"}});
  const preceding=await put({kind:"ticket",title:"Existing optional close",status:"completed",data:{location:property.id}});
  expect((await put({kind:"ticket",id:preceding.id,version:preceding.version,title:preceding.title,status:"closed"})).status).toBe("closed");
  await put({kind:"location",id:property.id,version:property.version,title:property.title,data:{require_closeout_signoff:true}});

  await page.reload();
  await page.getByTestId("nav-asset").click();
  await page.getByRole("textbox",{name:"Search assets"}).fill("HVAC-WA-003");
  await page.getByRole("button",{name:asset.title,exact:false}).first().click();
  await dialog(page).getByRole("button",{name:"Start work order for this asset",exact:true}).click();
  await expect(dialog(page).getByRole("combobox",{name:"Asset",exact:true})).toHaveValue(asset.id);
  await expect(dialog(page).getByRole("combobox",{name:"Location",exact:true})).toHaveValue(property.id);
  await page.screenshot({path:"artifacts/asset-work-order.png",animations:"disabled",fullPage:true});

  const order=await put({kind:"ticket",title:"Inspect West Annex thermostat",status:"completed",
    data:{location:property.id,asset:asset.id,resolution:"Replaced the sensor and verified start-up."}});
  const attempted=await page.request.post("/api/record",{data:{kind:"ticket",id:order.id,version:order.version,title:order.title,status:"closed",
    data:{closeout_signed_name:"Unverified signer"}}});
  expect(attempted.status()).toBe(409);
  expect((await attempted.json()).code).toBe("SIGNOFF");
  await signIn(guest,fixture.vendorEmail);
  const signed={id:order.id,version:order.version,acknowledged:true};
  expect((await guest.request.post("/api/maintenance/closeout",{data:signed})).status()).toBe(403);

  await page.goto("/workspace?record="+order.id);
  const approve=dialog(page).getByRole("button",{name:"Sign off and close"});
  await expect(approve).toBeDisabled();
  await dialog(page).getByRole("checkbox",{name:"I reviewed the saved work and approve closing it."}).check();
  await approve.click();
  const proof=dialog(page).getByText("Signed off by Riley Chen");
  await expect(proof).toBeVisible();
  await proof.scrollIntoViewIfNeeded();
  await page.screenshot({path:"artifacts/work-order-signoff.png",animations:"disabled",fullPage:true});
  const history=await (await page.request.get("/api/record?id="+order.id)).json();
  expect(history.events).toEqual(expect.arrayContaining([expect.objectContaining({type:"closeout_signed",
    detail:expect.objectContaining({signer:"Riley Chen",approved_version:order.version,resolution:"Replaced the sensor and verified start-up."})})]));
  expect((await page.request.post("/api/maintenance/closeout",{data:signed})).status()).toBe(409);
});

testWithGuest("property-specific work types stay attached after the property retires the label",async ({page,guest})=>{
  await signIn(page);
  async function put(draft:Record<string,unknown>) {
    const response=await page.request.post("/api/record",{data:draft});
    expect(response.ok(),await response.text()).toBeTruthy();
    return await response.json() as AppRecord;
  }
  const property=await put({kind:"location",title:"Annex with work types",status:"active",
    data:{timezone:zone,work_types:"Door access\nSuite reset"}});
  const suite=await put({kind:"unit",title:"Annex Suite 103",status:"active",data:{location:property.id,public:true}});
  const email=uniqueEmail("work-type");
  const ticket={requestId:randomUUID(),mode:"ticket",offer:suite.id,name:"Jordan Maintenance Guest",email,
    data:{description:"The access card stopped working.",work_type:"Door access"}};
  expect((await guest.request.post("/api/intake",{data:{...ticket,data:{...ticket.data,work_type:"Unknown type"}}})).status()).toBe(400);
  await guest.goto("/request");
  await guest.getByRole("radio",{name:/Annex Suite 103/}).check();
  const classification=guest.getByRole("combobox",{name:"Work type",exact:true});
  await classification.selectOption("Door access");
  await guest.screenshot({path:"artifacts/property-work-types.png",animations:"disabled",fullPage:true});
  const submitted=await guest.request.post("/api/intake",{data:ticket});
  expect(submitted.ok(),await submitted.text()).toBeTruthy();
  const {id}=await submitted.json();
  let row=(await (await page.request.get("/api/workspace")).json()).records.find((item:AppRecord)=>item.id===id) as AppRecord;
  expect(row.data.work_type).toBe("Door access");
  await put({kind:"location",id:property.id,title:property.title,version:property.version,data:{work_types:"Suite reset"}});
  for(const status of ["triaged","accepted"]) {
    row=await put({kind:"request",id:row.id,version:row.version,title:row.title,status});
    expect(row.data.work_type).toBe("Door access");
  }
  await page.goto("/workspace?record="+row.id);
  await dialog(page).getByRole("button",{name:"Create linked work order",exact:true}).click();
  await expect(dialog(page).getByRole("combobox",{name:"Work type",exact:true})).toHaveValue("Door access");
  const linked=await put({kind:"ticket",title:"Replace the access card",status:"triaged",data:{request:row.id,work_type:"Door access"}});
  expect(linked.data.work_type).toBe("Door access");
  const newRequest=await guest.request.post("/api/intake",{data:{...ticket,requestId:randomUUID()}});
  expect(newRequest.status()).toBe(400);
});
