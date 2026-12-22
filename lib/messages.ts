import { admin, appOrigin, integrationsMode, must } from "./database";
import { newToken, tokenHash } from "./intake";
import type { AppRecord, MessageRow, Profile } from "./model";
import { labelFor, stringValue, valueArray } from "./model";
import { assertOperator, assertReader, definition, recordById } from "./records";
import { isTwilioMessageSid, prepareTwilioSms, readTwilioWebhook, smsBodyLimit, submitTwilioSms, twilioInboundMessageTime, twilioXml, unconfirmedSmsNote } from "./twilio";
import { AppError, e164, parse, uuid } from "./validation";

export async function queueMessage(
  row: AppRecord,
  input: {channel:"email"|"sms";subject:string;body:string;due?:string;link?:boolean;dedup?:string;expectedVisit?:string;expectedVisitAt?:string;receipt?:string},
  profile?:Profile,
) {
  if (profile) {
    assertOperator(profile);
    assertReader(profile,row);
  }
  const db = admin();
  if (!row.customer_id) throw new AppError("Add a customer to send a message.");
  const contact = await recordById(db,row.customer_id);
  const email = stringValue(contact.data.email);
  const phone = e164(stringValue(contact.data.phone));
  const recipient = input.channel === "email" ? email : phone;
  if (!recipient) throw new AppError("This contact has no " + (input.channel === "email" ? "email." : "mobile number."));
  if (input.channel === "sms") {
    if (contact.data.sms_consent !== true) throw new AppError("Record the customer’s SMS opt-in first.",409,"CONSENT");
    const blocked = must(await db.from("app_sms_opt_out").select("phone").eq("phone",phone).eq("active",true).maybeSingle());
    if (blocked) throw new AppError("This number opted out of SMS.",409,"CONSENT");
  }
  const token = input.link ? newToken() : null;
  let body = input.body;
  if (token) body += "\n\nView and manage this item: " + appOrigin() + "/portal/" + token;
  if (input.channel === "sms") {
    body += "\nReply STOP to opt out.";
    if (body.length > smsBodyLimit) {
      throw new AppError("SMS can contain up to 1,600 characters including the customer link and opt-out text.");
    }
  }
  const fields = {record_id:row.id,channel:input.channel,recipient,subject:input.subject,body:body.slice(0,4000),
    due_at:input.due ?? new Date().toISOString(),dedup_key:input.dedup ?? null,expected_visit:input.expectedVisit??null,expected_visit_at:input.expectedVisitAt??null};
  const created=must(await db.rpc("app_enqueue_customer_message",{p_record:row.id,p_version:row.version,p_customer:row.customer_id,
    p_location:row.location_id,p_address:input.channel==="email"?email:stringValue(contact.data.phone),p_message:fields,
    p_hash:token?tokenHash(token):null,p_expires:token?new Date(Date.now()+30*86400000).toISOString():null,
    p_actor:profile?.id??null,p_receipt:input.receipt?tokenHash(input.receipt):null}));
  return {status:"queued",created:created===true};
}

export async function queueUpdate(row:AppRecord,reason:string,receipt?:string,profile?:Profile) {
  if (!row.customer_id) return;
  const db = admin();
  const contact = await recordById(db,row.customer_id);
  if (!contact.data.email) return;
  await queueMessage(row,{
    channel:"email",subject:definition.title + " update",
    body:row.title + " is now " + labelFor(row.status).toLowerCase() + ".",link:true,
    dedup:receipt?"public-intake:"+row.id:"status:"+row.id+":"+row.version+":"+reason,receipt,
  },profile);
}

export async function queueMaintenanceAlert(row:AppRecord) {
  if (row.kind !== "request" || row.version!==1 || !row.location_id || !["Emergency","Urgent"].includes(stringValue(row.data.priority))) return;
  const db = admin();
  const site = await recordById(db,row.location_id);
  const timezone = stringValue(site.data.timezone) || "America/Los_Angeles";
  const now = new Date();
  const weekday = new Intl.DateTimeFormat("en-US",{timeZone:timezone,weekday:"short"}).format(now);
  const hour = Number(new Intl.DateTimeFormat("en-US",{timeZone:timezone,hour:"numeric",hourCycle:"h23"}).format(now));
  const outsideHours = ["Sat","Sun"].includes(weekday) || hour < 8 || hour >= 18;
  const recipient = stringValue((outsideHours || row.data.priority === "Emergency")
    ? site.data.after_hours_email || site.data.email : site.data.email);
  if (!recipient) return;
  must(await db.from("app_messages").upsert({
    record_id:row.id,channel:"email",recipient,subject:row.data.priority + " maintenance request",
    body:row.title + " at " + site.title + ". Open the maintenance workspace to review it: " +
      appOrigin() + "/workspace?record=" + row.id,
    dedup_key:"alert:"+row.id+":public-intake",
    context_location_id:row.location_id,
  },{onConflict:"dedup_key",ignoreDuplicates:true}));
}

type Delivery = {
  status: "sent" | "suppressed" | "simulated" | "retry" | "failed" | "unconfirmed";
  id: string | null;
  error?: string | null;
  expectedStatus?: "unconfirmed";
};

async function deliver(job: MessageRow): Promise<Delivery> {
  const db = admin();
  let text = job.body;
  if (job.assignment_version != null) {
    const record = await recordById(db,job.record_id);
    const current=job.assignment_profile ? record.assignee_id===job.assignment_profile ||
      valueArray(record.data.helper_ids).includes(job.assignment_profile) : record.data.assignment_version===job.assignment_version;
    if (!current || ["completed","closed","cancelled"].includes(record.status)) return {status:"suppressed",id:null};
    text += "\n\nOpen the assigned work order: " + appOrigin() + "/workspace?record=" + record.id;
  }
  if (job.channel === "sms") {
    const blocked = must(await db.from("app_sms_opt_out").select("phone").eq("phone",job.recipient).eq("active",true).maybeSingle());
    const record = await recordById(db,job.record_id);
    const contact = record.customer_id && await recordById(db,record.customer_id);
    if (blocked || !contact || contact.data.sms_consent !== true || e164(stringValue(contact.data.phone)) !== job.recipient) {
      return {status:"suppressed",id:null};
    }
  }
  const mode = integrationsMode();
  const authorize=async (reserveSms=false)=>must(await db.rpc("app_authorize_message",{p_job:job.id,p_attempts:job.attempts,
    p_reserve_sms:reserveSms,p_note:reserveSms?unconfirmedSmsNote:null}))===true;
  if (mode === "demo") return await authorize()?{status:"simulated",id:"local-"+job.id}:{status:"suppressed",id:null};
  if (mode !== "live") return {status:"suppressed",id:null};
  if (job.channel === "email") {
    const key = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM;
    if (!key || !from) throw new AppError("Configure Resend before sending email.",503,"CONFIG");
    if(!await authorize())return {status:"suppressed",id:null};
    const response = await fetch("https://api.resend.com/emails",{
      method:"POST",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json","Idempotency-Key":job.id},
      body:JSON.stringify({from,to:[job.recipient],subject:job.subject,text}),
      signal:AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new AppError("Resend returned status " + response.status + ".",502,"PROVIDER");
    const result = await response.json() as {id?:string};
    return {status:"sent",id:result.id ?? null};
  }
  const message = prepareTwilioSms(job);
  // Atomically authorize and reserve the SMS submission. An unknown provider
  // outcome must not be retried as a second submission.
  if(!await authorize(true))return {status:"suppressed",id:null};
  return { ...await submitTwilioSms(message), expectedStatus: "unconfirmed" };
}

export async function processMessages() {
  const db = admin();
  const jobs = must(await db.rpc("app_claim_messages", { p_limit: 12 })) as MessageRow[];
  let processed = 0;
  await Promise.all(jobs.map(async (job) => {
    const retryAt = new Date(Date.now() + 2 ** job.attempts * 60000).toISOString();
    try {
      const delivery = await deliver(job);
      const retry = delivery.status === "retry" && job.attempts < 5;
      must(await db.from("app_messages").update({
        status: delivery.status === "retry" && !retry ? "failed" : delivery.status,
        provider_id: delivery.id,
        last_error: delivery.error ?? null,
        leased_at: null,
        ...(retry ? { due_at: retryAt } : {}),
      }).eq("id", job.id).eq("attempts", job.attempts).eq("status", delivery.expectedStatus ?? "sending"));
      processed++;
    } catch (error) {
      const reason = error instanceof AppError ? error.message : "The provider could not be reached.";
      must(await db.from("app_messages").update({
        status: job.attempts >= 5 ? "failed" : "retry",
        due_at: retryAt,
        last_error: reason,
        leased_at: null,
      }).eq("id", job.id).eq("attempts", job.attempts).eq("status", "sending"));
    }
  }));
  return { processed, claimed: jobs.length };
}

export async function handleTwilioSms(request: Request) {
  const { fields, phone: line } = await readTwilioWebhook(request);
  if (fields.To !== line || !isTwilioMessageSid(fields.MessageSid)) {
    throw new AppError("Unexpected Twilio inbound message.", 400);
  }

  const phone = e164(fields.From ?? "");
  const body = fields.Body ?? "";
  if (!phone) return twilioXml("<Response/>");
  const optedOut = fields.OptOutType === "STOP" || /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT|REVOKE|OPTOUT)$/i.test(body.trim());
  const optedBackIn = !optedOut && fields.OptOutType === "START";
  if (!body.trim() && !optedOut && !optedBackIn) return twilioXml("<Response/>");

  const db = admin();
  if (optedOut || optedBackIn) {
    const occurredAt = await twilioInboundMessageTime(fields.MessageSid, phone);
    if (optedBackIn && !occurredAt) {
      throw new AppError("Could not verify the Twilio opt-in. Check the message read permission and retry delivery.", 503, "PROVIDER");
    }
    must(await db.rpc("app_apply_twilio_sms_consent", {
      p_phone: phone, p_message_sid: fields.MessageSid, p_active: optedOut, p_occurred_at: occurredAt,
    }));
  }
  if (body.trim()) {
    const match = must(await db.from("app_messages").select("record_id,context_location_id,context_customer_id,context_address")
      .eq("channel", "sms").eq("recipient", phone).in("status", ["sent", "delivered"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle());
    if (match) {
      must(await db.from("app_messages").upsert({
        record_id: match.record_id,
        context_location_id:match.context_location_id,
        context_customer_id:match.context_customer_id,
        context_address:match.context_address,
        channel: "sms",
        recipient: phone,
        subject: optedOut ? "SMS opt-out" : optedBackIn ? "SMS re-opt-in" : "Text reply",
        body: body.slice(0, smsBodyLimit),
        status: "received",
        provider_id: fields.MessageSid,
        dedup_key: "twilio:" + fields.MessageSid,
      }, { onConflict: "dedup_key", ignoreDuplicates: true }));
    }
  }
  return twilioXml("<Response/>");
}

export async function handleTwilioStatus(request: Request) {
  const { fields, phone, url } = await readTwilioWebhook(request);
  const providerId = fields.MessageSid;
  if (!isTwilioMessageSid(providerId) || (fields.From && fields.From !== phone)) {
    throw new AppError("Unexpected Twilio message status.", 400);
  }
  const jobId = parse(uuid, url.searchParams.get("job"));
  const providerStatus = fields.MessageStatus;
  const failed = ["failed", "undelivered", "canceled"].includes(providerStatus);
  if (!failed && providerStatus !== "sent" && providerStatus !== "delivered") return new Response(null, { status: 204 });

  const code = /^\d{5}$/.test(fields.ErrorCode ?? "") ? " (" + fields.ErrorCode + ")" : "";
  let update = admin().from("app_messages").update({
    provider_id: providerId,
    status: failed ? "failed" : providerStatus,
    leased_at: null,
    last_error: failed ? "Twilio reported " + providerStatus + code + "." : null,
  }).eq("id", jobId).eq("channel", "sms")
    .in("status", providerStatus === "sent" ? ["unconfirmed"] : ["sent", "unconfirmed"])
    .or("provider_id.is.null,provider_id.eq." + providerId);
  if (fields.To) update = update.eq("recipient", fields.To);
  must(await update);
  return new Response(null, { status: 204 });
}
