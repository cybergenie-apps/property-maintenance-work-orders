import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { admin, first, integrationsMode, must, publicConfig } from "../lib/database";
import { processMessages } from "../lib/messages";
import { definition } from "../lib/definition";
import type { AppRecord, Charge, Profile } from "../lib/model";
import { tenantAccount } from "../lib/tenant-account";
import { requireDemoTarget } from "../scripts/demo-target.mjs";

Object.assign(process.env,requireDemoTarget());
const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;ownerEmail:string;guestEmail:string;scopedEmail:string;password:string;memberUser:string;otherUser:string;
  unusedAt:string;unusedEnd:string;
};
const db = admin();
const url = publicConfig();
const newClient = () => createClient(url.url,url.key,{auth:{persistSession:false,autoRefreshToken:false}});
const guest = newClient();
const staff = newClient();
const anon = newClient();
const auth = await guest.auth.signInWithPassword({email:fixture.guestEmail,password:fixture.password});
assert.equal(auth.error,null,"A synthetic customer can use Supabase Auth.");
const staffAuth = await staff.auth.signInWithPassword({email:fixture.scopedEmail,password:fixture.password});
assert.equal(staffAuth.error,null);
const staffUser = staffAuth.data.user;
assert.ok(staffUser,"A synthetic staff account can use Supabase Auth.");
assert.deepEqual(must(await guest.from("app_records").select("id")),[],"Customers use the filtered API, not raw sensitive records.");
assert.deepEqual(must(await staff.from("app_records").select("id").eq("id",fixture.ids.remote)),[]);
assert.ok((await anon.from("app_records").select("id")).error,"Anonymous callers cannot read application records.");
const unauthorized = await guest.rpc("app_save_record",{p_actor:null,p_row:{id:randomUUID(),kind:"job",title:"Guest write",status:"new"}});
assert.ok(unauthorized.error,"Authenticated customers cannot directly invoke privileged mutation.");
console.log("✓ Migrations, authentication, row access, and restricted RPCs");

if (definition.slug === "tenant-maintenance") {
  const created = new Set<string>();
  let queuedCostMessageId: string | undefined;
  const requestKey = randomUUID();
  async function request(profileId?:string,key=randomUUID(),unit=fixture.ids.offer) {
    const result = first(must(await db.rpc("app_create_intake",{
      p_key:key,p_bucket:requestKey,
      p_contact:{name:"Synthetic requester",email:fixture.guestEmail,profile_id:profileId},
      p_row:{id:randomUUID(),kind:"request",title:"Synthetic maintenance intake",status:"new",
        location_id:fixture.ids.site,data:{unit,description:"Check a test fitting.",priority:"Routine"}},
      p_resources:[],p_quantity:1,p_credit:null,p_token_hash:key,p_token_expires:new Date(Date.now()+60000).toISOString(),
    })) as AppRecord | AppRecord[]);
    created.add(result.id);
    return result;
  }
  try {
    const unverified = await request(undefined,requestKey);
    assert.equal(unverified.customer_id,null);
    assert.equal(unverified.data.requester_email,fixture.guestEmail);
    assert.equal((await request(fixture.memberUser,requestKey)).id,unverified.id);
    assert.equal(must(await db.from("app_portal_links").select("record_id").eq("record_id",unverified.id))?.length,1);
    assert.equal((await request(fixture.memberUser,randomUUID(),fixture.ids.common)).customer_id,fixture.ids.member);
    const propertyTenant = first(must(await db.from("app_records").insert({
      kind:"customer",title:"Synthetic property tenant",status:"active",location_id:fixture.ids.site,
    }).select("id").single()));
    created.add(propertyTenant.id);
    const eligibleTenants = async (unit:string) => must(await db.rpc("app_request_tenants",{
      p_unit:unit,p_property:fixture.ids.site,p_timezone:"America/Los_Angeles",
    })) as {id:string}[];
    assert.ok((await eligibleTenants(fixture.ids.common)).some(tenant=>tenant.id===propertyTenant.id),
      "A current property assignment is sufficient for a shared-area request.");
    assert.ok(!(await eligibleTenants(fixture.ids.offer)).some(tenant=>tenant.id===propertyTenant.id),
      "A property assignment does not verify a tenant for a private suite.");
    const sharedWork = first(must(await db.from("app_records").insert({
      kind:"ticket",title:"Synthetic shared-area work",status:"new",location_id:fixture.ids.site,
      customer_id:propertyTenant.id,data:{unit:fixture.ids.common},
    }).select("id").single()));
    created.add(sharedWork.id);
    const staffProfile = first(must(await db.from("app_profiles").select("*").eq("id",staffUser.id).single())) as Profile;
    const sharedHistory = await tenantAccount(staffProfile,fixture.ids.common);
    assert.ok(sharedHistory.tenants.some(tenant=>tenant.id===propertyTenant.id),
      "Shared-area history includes contacts with an independent property relationship.");
    const formerLease = first(must(await db.from("app_records").insert({
      kind:"occupancy",title:"Synthetic former property tenant",status:"ended",location_id:fixture.ids.site,
      parent_id:fixture.ids.offer,customer_id:propertyTenant.id,data:{move_in:"2020-01-01",move_out:"2021-01-01"},
    }).select("id").single()));
    created.add(formerLease.id);
    assert.ok(!(await eligibleTenants(fixture.ids.common)).some(tenant=>tenant.id===propertyTenant.id),
      "Recorded former occupancy cannot establish a current shared-area association.");
    assert.equal((await request(fixture.otherUser)).customer_id,null);
    const unrelated = await db.from("app_records").update({customer_id:fixture.ids.other}).eq("id",unverified.id);
    assert.match(unrelated.error?.message ?? "",/^TENANT_LINK:/);
    const ticket = first(must(await db.from("app_records").insert({
      kind:"ticket",title:"Synthetic linked work",status:"new",location_id:fixture.ids.site,
      parent_id:unverified.id,customer_id:fixture.ids.other,
    }).select("*").single()) as AppRecord | null);
    created.add(ticket.id);
    assert.equal(ticket.customer_id,null,"Work stays unlinked until the request has a verified tenant.");
    must(await db.from("app_records").update({customer_id:fixture.ids.member}).eq("id",unverified.id));
    const workTenant = async (id:string) => must(await db.from("app_records").select("customer_id").eq("id",id).single())?.customer_id;
    assert.equal(await workTenant(ticket.id),fixture.ids.member);
    const remoteTicket = first(must(await db.from("app_records").insert({
      kind:"ticket",title:"Synthetic work at the other property",status:"new",location_id:fixture.ids.remote,parent_id:unverified.id,
    }).select("id").single()));
    created.add(remoteTicket.id);
    assert.equal(await workTenant(remoteTicket.id),null);
    must(await db.from("app_records").update({customer_id:null}).eq("id",unverified.id));
    assert.equal(await workTenant(ticket.id),null);
    must(await db.from("app_records").update({customer_id:fixture.ids.member}).eq("id",unverified.id));
    assert.equal(await workTenant(ticket.id),fixture.ids.member);
    assert.equal(await workTenant(remoteTicket.id),null,"Account confirmation does not transfer work from another property.");
    must(await db.from("app_records").update({status:"accepted"}).eq("id",unverified.id));
    must(await db.from("app_records").update({status:"completed"}).eq("id",ticket.id));
    const readProgress = async () => must(await db.from("app_records").select("status,data").eq("id",unverified.id).single());
    assert.equal((await readProgress())?.status,"resolved","Work outside the request scope does not hold its progress open.");
    must(await db.from("app_records").update({location_id:null,customer_id:null,data:{}}).eq("id",unverified.id));
    const reopened = await readProgress();
    assert.equal(reopened?.status,"accepted");
    assert.equal(reopened?.data.completed_at,undefined);
    must(await db.from("app_records").update({location_id:fixture.ids.site,data:{unit:fixture.ids.offer}}).eq("id",unverified.id));
    const resolved = await readProgress();
    assert.equal(resolved?.status,"resolved");
    assert.equal(typeof resolved?.data.completed_at,"string");

    const unit = first(must(await db.from("app_records").insert({
      kind:"unit",title:"Synthetic vacated suite",status:"active",location_id:fixture.ids.site,
      customer_id:fixture.ids.member,data:{unit_type:"Executive suite"},
    }).select("id").single()));
    created.add(unit.id);
    const occupancy = first(must(await db.from("app_records").insert({
      kind:"occupancy",title:"Synthetic ended occupancy",status:"ended",location_id:fixture.ids.site,
      parent_id:unit.id,customer_id:fixture.ids.member,data:{move_in:"2024-01-01",move_out:"2025-01-01"},
    }).select("id").single()));
    created.add(occupancy.id);
    assert.equal((await request(fixture.memberUser,randomUUID(),unit.id)).customer_id,null,
      "An ended lease supersedes a stale unit assignment.");
    must(await db.from("app_records").update({status:"archived"}).eq("id",occupancy.id));
    assert.equal((await request(fixture.memberUser,randomUUID(),unit.id)).customer_id,null,
      "An archived lease still records the former tenant's move-out.");

    const legacy = first(must(await db.from("app_records").insert({
      kind:"request",title:"Synthetic legacy request",status:"new",location_id:fixture.ids.site,
      customer_id:fixture.ids.member,data:{unit:fixture.ids.offer},
    }).select("id").single()));
    created.add(legacy.id);
    const existingLegacyWork = first(must(await db.from("app_records").insert({
      kind:"ticket",title:"Synthetic pre-existing legacy work",status:"new",location_id:fixture.ids.site,
      customer_id:fixture.ids.member,parent_id:legacy.id,
    }).select("id").single()));
    created.add(existingLegacyWork.id);
    const existingCost = first(must(await db.from("app_records").insert({
      kind:"work_cost",title:"Synthetic linked expense",status:"draft",location_id:fixture.ids.site,
      customer_id:fixture.ids.member,parent_id:existingLegacyWork.id,
    }).select("id").single()));
    created.add(existingCost.id);
    must(await db.from("app_intake").insert({id:randomUUID(),bucket:requestKey,record_id:legacy.id}));
    const accountAllowed = async (id:string,tenant=fixture.ids.member) => must(await db.rpc("app_maintenance_account_allowed",{
      p_record:id,p_customer:tenant,
    }));
    const workspace = async () => (must(await db.rpc("app_customer_workspace",{p_actor:fixture.memberUser})) as AppRecord[])
      .map(row=>row.id);
    assert.equal(await accountAllowed(legacy.id),false);
    assert.equal(await accountAllowed(existingLegacyWork.id),false);
    assert.ok(!(await workspace()).includes(legacy.id) && !(await workspace()).includes(existingLegacyWork.id));
    assert.equal(await accountAllowed(existingCost.id),false,
      "An expense follows the access of its parent work order.");
    assert.ok(!(await workspace()).includes(existingCost.id));
    const legacyTicket = first(must(await db.from("app_records").insert({
      kind:"ticket",title:"Synthetic work from legacy intake",status:"new",location_id:fixture.ids.site,parent_id:legacy.id,
    }).select("id").single()));
    created.add(legacyTicket.id);
    assert.equal(await workTenant(legacyTicket.id),null,"An unverified legacy link is not carried to new work.");
    const legacyChange = await db.from("app_records").update({customer_id:fixture.ids.other}).eq("id",legacy.id);
    assert.match(legacyChange.error?.message ?? "",/^TENANT_LINK:/);
    must(await db.from("app_records").update({customer_id:null}).eq("id",legacy.id));
    must(await db.from("app_records").update({customer_id:fixture.ids.member}).eq("id",legacy.id));
    assert.equal(await workTenant(legacyTicket.id),fixture.ids.member);
    assert.equal(await accountAllowed(existingLegacyWork.id),true);
    assert.equal(await accountAllowed(existingLegacyWork.id,fixture.ids.other),false,
      "Another account cannot use the current tenant's verification.");
    assert.ok((await workspace()).includes(legacy.id) && (await workspace()).includes(existingLegacyWork.id));
    assert.equal(await accountAllowed(existingCost.id),true);
    assert.ok((await workspace()).includes(existingCost.id));
    const queuedCostMessage = first(must(await db.from("app_messages").insert({
      record_id:existingCost.id,channel:"email",recipient:fixture.guestEmail,
      subject:"Synthetic expense update",body:"Synthetic queued message.",due_at:"2000-01-01T00:00:00Z",
    }).select("id").single()));
    queuedCostMessageId = queuedCostMessage.id;
    must(await db.from("app_records").update({customer_id:null}).eq("id",legacy.id));
    assert.equal(await accountAllowed(existingCost.id),false,
      "Clearing the verified tenant also clears their access to linked expenses.");
    assert.equal(integrationsMode(),"demo");
    await processMessages();
    assert.equal(must(await db.from("app_messages").select("status").eq("id",queuedCostMessage.id).single())?.status,
      "suppressed","A queued expense email follows the current request account.");
    assert.ok((await guest.rpc("app_customer_workspace",{p_actor:fixture.memberUser})).error);
    assert.ok((await guest.rpc("app_request_tenants",{
      p_unit:fixture.ids.offer,p_property:fixture.ids.site,p_timezone:"America/Los_Angeles",
    })).error,"Tenant choice data stays behind the workspace API.");

  } finally {
    if (queuedCostMessageId) must(await db.from("app_messages").delete().eq("id",queuedCostMessageId));
    if (created.size) must(await db.from("app_records").delete().in("id",[...created]));
  }
  console.log("✓ Private intake, verified tenant association, and request retry");
}

{
  const phone = "+14155550116";
  const initialStop = "2026-11-27T10:00:00Z";
  const event = (active:boolean, occurredAt:string|null) => ({
    p_phone:phone, p_message_sid:"SM"+randomUUID().replaceAll("-",""), p_active:active, p_occurred_at:occurredAt,
  });
  const start = event(false,"2026-11-27T10:01:00Z");
  const olderStop = event(true,initialStop);
  const sameSecondStop = event(true,start.p_occurred_at);
  const sameSecondStart = event(false,start.p_occurred_at);
  const verifiedStart = event(false,"2026-11-27T10:02:00Z");
  const unverifiedStart = event(false,null);
  const unverifiedStop = event(true,null);
  const apply = async (value: ReturnType<typeof event>) => must(await db.rpc("app_apply_twilio_sms_consent",value));
  const active = async () => first(must(await db.from("app_sms_opt_out").select("active").eq("phone",phone).single())).active;
  try {
    must(await db.from("app_sms_opt_out").insert({phone,recorded_at:initialStop}));
    assert.equal(await active(),true,"Existing opt-outs are active.");
    assert.ok((await guest.rpc("app_apply_twilio_sms_consent",start)).error);
    assert.ok((await db.rpc("app_apply_twilio_sms_consent",unverifiedStart)).error);
    await apply(start);
    assert.equal(await active(),false,"A newer verified START lifts the Twilio block.");
    await apply(olderStop);
    assert.equal(await active(),false,"An older STOP cannot clear newer re-consent.");
    await Promise.all([apply(sameSecondStop),apply(sameSecondStart)]);
    assert.equal(await active(),true,"STOP wins a tie between events in the same second.");
    await apply(start);
    assert.equal(await active(),true,"Retrying the same START cannot undo a later STOP.");
    await apply(verifiedStart);
    await apply(sameSecondStop);
    assert.equal(await active(),false,"Retrying the same STOP preserves newer re-consent.");
    await apply(unverifiedStop);
    assert.equal(await active(),true,"STOP still blocks texts when Twilio message lookup is unavailable.");
  } finally {
    must(await db.from("app_sms_opt_out").delete().eq("phone",phone));
    must(await db.from("app_provider_events").delete().eq("provider","twilio_sms_consent")
      .in("id",[start,olderStop,sameSecondStop,sameSecondStart,verifiedStart,unverifiedStart,unverifiedStop].map(({p_message_sid}) => p_message_sid)));
  }
  console.log("✓ Twilio consent ordering, duplicate events, and access checks");
}

const resource = first(must(await db.from("app_records").insert({kind:"resource",title:"Synthetic race room",
  status:"active",data:{capacity:1}}).select("*").single()) as AppRecord|null);
const idA = randomUUID();
const idB = randomUUID();
const body = (id:string,title:string,hold?:string) => ({
  p_actor:null,p_row:{id,kind:"test_booking",title,status:"pending",version:0,starts_at:fixture.unusedAt,
    ends_at:fixture.unusedEnd,hold_until:hold ?? null,amount_cents:7500},p_resources:[resource.id],p_quantity:1,
});
const hold = new Date(Date.now()+1800000).toISOString();
const results = await Promise.all([
  db.rpc("app_save_record",body(idA,"Concurrent visitor A",hold)),
  db.rpc("app_save_record",body(idB,"Concurrent visitor B",hold)),
]);
try {
  assert.equal(results.filter(({error})=>error===null).length,1);
  assert.match(results.find(({error})=>error)?.error?.message ?? "",/CAPACITY:/);
  const winner = first(results.find(({error})=>!error)!.data as AppRecord|AppRecord[]);
  const charge = first(must(await db.rpc("app_begin_payment",{p_record:winner.id,p_version:winner.version,
    p_purpose:"booking",p_amount:7500,p_period:null,p_target:"confirmed"})) as Charge|Charge[]);
  const past = new Date(Date.now()-60000).toISOString();
  must(await db.from("app_records").update({hold_until:past}).eq("id",winner.id));
  must(await db.from("app_allocations").update({expires_at:past}).eq("record_id",winner.id));
  const nextId = winner.id===idA ? idB:idA;
  const next = first(must(await db.rpc("app_save_record",body(nextId,"New visitor",hold))) as AppRecord|AppRecord[]);
  const event = {p_event_id:"evt_database_"+charge.id,p_payment:charge.id,p_category:"paid",
    p_amount:7500,p_currency:"usd",p_checkout:"checkout_fixture",p_intent:"intent_fixture",p_subscription:null};
  assert.equal(must(await db.rpc("app_apply_payment",event)),"needs_review");
  assert.equal(must(await db.rpc("app_apply_payment",event)),"duplicate");
  const confirmed = first(must(await db.from("app_records").select("*").eq("id",winner.id).single()) as AppRecord|null);
  assert.equal(confirmed.status,"pending");
  assert.equal(confirmed.data.payment_status,"needs_review");
  assert.equal(next.status,"pending");
  must(await db.from("app_provider_events").delete().eq("id",event.p_event_id));
  must(await db.from("app_payments").delete().eq("id",charge.id));
} finally {
  must(await db.from("app_records").delete().in("id",[idA,idB]));
  must(await db.from("app_records").delete().eq("id",resource.id));
}
console.log("✓ Concurrent capacity, expired-hold reconciliation, and idempotent payment events");


if (definition.slug === "studio-booking") {
  const passId = randomUUID();
  const bookingId = randomUUID();
  const renewalId = "evt_renewal_" + passId;
  const failedId = "evt_failed_" + passId;
  must(await db.from("app_records").insert([{id:passId,kind:"pass",title:"Synthetic membership cycle",status:"active",
    customer_id:fixture.ids.member,data:{credits:5}},
    {id:bookingId,kind:"enrollment",title:"Synthetic previous-cycle visit",status:"checked_in",customer_id:fixture.ids.member,data:{}}]));
  const charge = first(must(await db.from("app_payments").insert({record_id:passId,purpose:"membership",amount:5000,
    currency:"usd",status:"paid",period:"month",provider_subscription:"sub_cycle_fixture"}).select("*").single()) as Charge|null);
  try {
    must(await db.from("app_credit_uses").insert({pass_id:passId,enrollment_id:bookingId,cycle:0}));
    const next = {p_event_id:renewalId,p_payment:charge.id,p_category:"renewal",p_amount:5000,p_currency:"usd",
      p_checkout:null,p_intent:null,p_subscription:"sub_cycle_fixture",p_occurred_at:10};
    assert.equal(must(await db.rpc("app_apply_payment",next)),"active");
    assert.equal(must(await db.rpc("app_apply_payment",next)),"duplicate");
    const renewed = first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(renewed.data.credit_cycle,1);
    assert.deepEqual(must(await db.from("app_credit_uses").select("enrollment_id").eq("pass_id",passId).eq("cycle",1)),[]);
    assert.equal(must(await db.rpc("app_apply_payment",{...next,p_event_id:failedId,p_category:"renewal_failed",p_occurred_at:20})),"overdue");
    const failed = first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(failed.status,"overdue");
  } finally {
    must(await db.from("app_provider_events").delete().in("id",[renewalId,failedId]));
    must(await db.from("app_credit_uses").delete().eq("pass_id",passId));
    must(await db.from("app_payments").delete().eq("record_id",passId));
    must(await db.from("app_records").delete().in("id",[bookingId,passId]));
  }
  console.log("✓ Recurring membership renewal resets credits and failed billing marks the pass overdue");
}
