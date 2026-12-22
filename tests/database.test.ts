import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { createClient } from "@supabase/supabase-js";
import { admin, first, integrationsMode, must, publicConfig } from "../lib/database";
import { definition } from "../lib/definition";
import { processScheduledRecords } from "../lib/operations";
import type { AppRecord, Charge } from "../lib/model";

loadEnvFile(".env.local");
assert.equal(integrationsMode(),"demo","Tests require a loopback database with synthetic data.");
const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;ownerEmail:string;guestEmail:string;scopedEmail:string;managerEmail:string;manager:string;password:string;
  unusedAt:string;unusedEnd:string;
};
const db = admin();
const url = publicConfig();
const newClient = () => createClient(url.url,url.key,{auth:{persistSession:false,autoRefreshToken:false}});
const guest = newClient();
const staff = newClient();
const manager = newClient();
const anon = newClient();
const auth = await guest.auth.signInWithPassword({email:fixture.guestEmail,password:fixture.password});
assert.equal(auth.error,null,"A synthetic customer can use Supabase Auth.");
assert.equal((await staff.auth.signInWithPassword({email:fixture.scopedEmail,password:fixture.password})).error,null);
assert.equal((await manager.auth.signInWithPassword({email:fixture.managerEmail,password:fixture.password})).error,null);
assert.deepEqual(must(await guest.from("app_records").select("id")),[],"Customers use the filtered API, not raw sensitive records.");
assert.deepEqual(must(await staff.from("app_records").select("id").eq("id",fixture.ids.remote)),[]);
assert.deepEqual(must(await manager.from("app_records").select("id").eq("id",fixture.ids.remote)),[]);
assert.deepEqual(must(await manager.from("app_records").select("id").eq("id",fixture.ids.site)),[{id:fixture.ids.site}]);
assert.ok((await anon.from("app_records").select("id")).error,"Anonymous callers cannot read application records.");
const unauthorized = await guest.rpc("app_save_record",{p_actor:null,p_row:{id:randomUUID(),kind:"job",title:"Guest write",status:"new"}});
assert.ok(unauthorized.error,"Authenticated customers cannot directly invoke privileged mutation.");
const remoteRecord=first(must(await db.from("app_records").select("*").eq("id",fixture.ids.remote).single())) as AppRecord;
const remoteChange=await db.rpc("app_write_record",{p_actor:fixture.manager,p_role:"manager",p_location:fixture.ids.site,
  p_row:{...remoteRecord,title:"Wrong location"}});
assert.match(remoteChange.error?.message??"",/ACCESS:/);
assert.ok((await manager.rpc("app_write_record",{p_actor:fixture.manager,p_role:"manager",p_location:fixture.ids.site,
  p_row:remoteRecord})).error,"Authenticated accounts cannot invoke privileged mutation directly.");
const inheritedProperty=first(must(await db.from("app_records").insert({kind:"location",title:"Synthetic nested legacy property",
  status:"active",location_id:fixture.ids.site}).select("id").single()));
assert.deepEqual(must(await manager.from("app_records").select("id").eq("id",inheritedProperty.id)),[]);
assert.deepEqual(must(await staff.from("app_records").select("id").eq("id",inheritedProperty.id)),[]);
console.log("✓ Migrations, authentication, row access, and restricted RPCs");

{
  const parent=first(must(await db.from("app_records").insert({kind:"request",title:"Synthetic request boundary",status:"accepted",
    location_id:fixture.ids.site,customer_id:fixture.ids.member,data:{unit:fixture.ids.offer}}).select("id").single()));
  const result=await db.from("app_records").insert({kind:"ticket",title:"Synthetic unrelated work",status:"new",
    location_id:fixture.ids.remote,parent_id:parent.id,customer_id:fixture.ids.other,data:{unit:fixture.ids.otherUnit}});
  assert.match(result.error?.message??"",/RELATION:/);
  const cost=await db.from("app_records").insert({kind:"work_cost",title:"Synthetic unrelated cost",status:"posted",
    location_id:fixture.ids.remote,parent_id:fixture.ids.primary});
  assert.match(cost.error?.message??"",/RELATION:/);
  const archived=first(must(await db.from("app_records").insert({kind:"occupancy",title:"Synthetic historic occupancy",status:"archived",
    location_id:fixture.ids.site,parent_id:fixture.ids.offer,customer_id:fixture.ids.other,
    data:{unit:fixture.ids.offer,move_in:"2020-01-01",move_out:"2020-02-01"}}).select("*").single())) as AppRecord;
  const activate=await db.rpc("app_write_record",{p_actor:fixture.manager,p_role:"manager",p_location:fixture.ids.site,
    p_row:{...archived,status:"ended"}});
  assert.match(activate.error?.message??"",/ACCESS:/);
  must(await db.from("app_records").delete().eq("id",archived.id));
  console.log("✓ Work and cost relationship integrity");
}

{
  const contact=first(must(await db.from("app_records").insert({kind:"customer",title:"Synthetic association tenant",status:"active",
    data:{email:"association-check@example.test"}}).select("id").single()));
  const unit=first(must(await db.from("app_records").insert({kind:"unit",title:"Synthetic association unit",status:"active",
    location_id:fixture.ids.site,customer_id:contact.id,data:{public:true,customer:contact.id}}).select("id").single()));
  const id=randomUUID(),key=randomUUID(),hash=randomUUID().replaceAll("-","");
  const args={p_key:key,p_bucket:"synthetic-association-check",p_contact:{name:"Synthetic tenant",email:"association-check@example.test"},
    p_row:{id,kind:"request",title:"Synthetic receipt",status:"new",version:0,location_id:fixture.ids.site,data:{unit:unit.id}},
    p_resources:[],p_quantity:1,p_credit:null,p_token_hash:hash,p_token_expires:new Date(Date.now()+86400000).toISOString()};
  try {
    const saved=first(must(await db.rpc("app_create_intake",args)) as AppRecord|AppRecord[]);
    assert.equal(saved.customer_id,contact.id);
    assert.equal(first(must(await db.rpc("app_resolve_portal",{p_hash:hash})) as AppRecord|AppRecord[]).id,id);
    must(await db.from("app_records").update({customer_id:null,data:{public:true,customer:null}}).eq("id",unit.id));
    assert.match((await db.rpc("app_resolve_portal",{p_hash:hash})).error?.message??"",/NOT_FOUND:/);
    must(await db.from("app_records").update({customer_id:contact.id,data:{public:true,customer:contact.id}}).eq("id",unit.id));
    assert.match((await db.rpc("app_resolve_portal",{p_hash:hash})).error?.message??"",/NOT_FOUND:/);
  } finally {
    must(await db.from("app_intake").delete().eq("id",key));
    must(await db.from("app_records").delete().eq("id",id));
    must(await db.from("app_records").delete().eq("id",unit.id));
    must(await db.from("app_records").delete().eq("id",contact.id));
  }
  console.log("✓ Restored association does not restore an expired receipt");
}

{
  const due=new Date(Date.now()-86400000).toISOString().slice(0,10);
  const asset=first(must(await db.from("app_records").insert({kind:"asset",title:"Synthetic moved asset",status:"active",
    location_id:fixture.ids.site}).select("id").single()));
  const rows=must(await db.from("app_records").insert([
    {kind:"preventive",title:"Synthetic review plan",status:"active",location_id:fixture.ids.site,
      data:{location:fixture.ids.site,asset:asset.id,next_due:due,interval_days:30}},
    {kind:"preventive",title:"Synthetic valid plan",status:"active",location_id:fixture.ids.site,
      data:{location:fixture.ids.site,next_due:due,interval_days:30}},
  ]).select("id,title"))??[];
  const bad=rows.find(row=>row.title==="Synthetic review plan")!,good=rows.find(row=>row.title==="Synthetic valid plan")!;
  try {
    must(await db.from("app_records").update({location_id:fixture.ids.remote}).eq("id",asset.id));
    await processScheduledRecords();
    const badPlan=first(must(await db.from("app_records").select("data").eq("id",bad.id).single()));
    const goodPlan=first(must(await db.from("app_records").select("data").eq("id",good.id).single()));
    assert.equal(badPlan.data.next_due,due);
    assert.notEqual(goodPlan.data.next_due,due);
    const flagged=must(await db.from("app_events").select("id").eq("record_id",bad.id).eq("type","preventive_plan_needs_review"));
    assert.equal(flagged?.length,1);
  } finally {
    must(await db.from("app_records").delete().eq("data->>preventive",good.id));
    must(await db.from("app_records").delete().in("id",[bad.id,good.id]));
    must(await db.from("app_records").delete().eq("id",asset.id));
  }
  console.log("✓ Invalid preventive context does not block valid scheduled work");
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
