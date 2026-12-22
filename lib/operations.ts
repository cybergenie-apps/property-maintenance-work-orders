import { procedureEntries,procedureSteps } from "./procedure";
import { contactPreference,scheduleMaintenanceReminders } from "./maintenance-notices";
import { createHash, randomUUID } from "node:crypto";
import { admin, first, integrationsMode, must } from "./database";
import type { AppRecord, Charge, EventRow, FileRow, MessageRow, Profile, RecordDraft } from "./model";
import { canView, isOperator, operatorLocation, stringValue } from "./model";
import { createPortalLink, portalRecord, portalView, tokenHash } from "./intake";
import { assertManager, assertOperator, assertReader, copiedValue, definition, entityFor, prepareRecord, recordById, validMaintenanceIds, writePrepared } from "./records";
import { AppError, draftSchema, fieldToDraft, parse } from "./validation";
import { csvCell, readCsv } from "./csv";
import { queueMessage, queueUpdate } from "./messages";

export function stableUuid(value:string) {
  const hex = createHash("sha256").update(value).digest("hex");
  return [hex.slice(0,8),hex.slice(8,12),"4"+hex.slice(13,16),"a"+hex.slice(17,20),hex.slice(20,32)].join("-");
}

export async function recordDetails(profile:Profile,id:string) {
  const db = admin();
  const row = await recordById(db,id);
  assertReader(profile,row);
  const contextValid=(await validMaintenanceIds(db,[row.id])).has(row.id);
  const files = must(await db.from("app_files").select("id,filename,mime,created_at,procedure_step")
    .eq("record_id",id).order("created_at",{ascending:false}).limit(30)) as FileRow[];
  if (profile.role === "customer") {
    if(!contextValid)throw new AppError("This record could not be found.",404);
    const view=await portalView(db,row);
    const current=await recordById(db,id);
    assertReader(profile,current);
    if(current.version!==row.version||!(await validMaintenanceIds(db,[id])).has(id))throw new AppError("Refresh this record.",409,"STALE");
    return {view,files:[],events:[],messages:[],payments:[]};
  }
  let eventQuery = db.from("app_events").select("id,actor_id,type,detail,created_at").eq("record_id",id);
  if (profile.role === "vendor") eventQuery = eventQuery.in("type",["created","status_changed","updated"]);
  const events = must(await eventQuery.order("id",{ascending:false}).limit(30)) as EventRow[];
  if (profile.role === "vendor") return {files,events,messages:[],payments:[]};
  const scope=operatorLocation(profile);
  const contactAllowed=!scope||!row.customer_id||(
    must(await db.rpc("app_property_contact_ids",{p_property:scope,p_customers:[row.customer_id]})) as string[]
  ).includes(row.customer_id);
  let messageQuery=db.from("app_messages").select("*").eq("record_id",id);
  if(scope)messageQuery=messageQuery.eq("context_location_id",scope);
  const [messageResult,paymentResult,creditResult] = await Promise.all([
    !scope||contextValid&&contactAllowed?messageQuery.order("created_at",{ascending:false}).limit(20):
      Promise.resolve({data:[],error:null}),
    db.from("app_payments").select("*").eq("record_id",id).order("created_at",{ascending:false}).limit(20),
    db.from("app_credit_uses").select("pass_id").eq("pass_id",id).eq("cycle",row.data.credit_cycle ?? 0),
  ]);
  const feedback=["request","ticket"].includes(row.kind)?await contactPreference(db,row.id):null;
  return {files,events,feedback,contextValid,messages:must(messageResult) as MessageRow[],
    payments:must(paymentResult) as Charge[],creditsUsed:(must(creditResult) as unknown[]).length};
}

export async function teamDirectory(profile:Profile) {
  if (!isOperator(profile)) return [];
  const db = admin();
  let query=db.from("app_profiles").select("id,name,role,active,location_id").neq("role","customer").eq("active",true);
  const scope=operatorLocation(profile);
  if(scope)query=query.or("location_id.is.null,location_id.eq."+scope);
  return must(await query.order("name").limit(300)) as Profile[];
}

export async function inviteTeam(
  profile:Profile,input:{name:string;email:string;role:"manager"|"staff"|"vendor"|"customer";location?:string;customer?:string},
) {
  assertManager(profile);
  if (profile.role !== "owner" && input.role === "manager") throw new AppError("Only an owner can invite a manager.",403);
  const scope=operatorLocation(profile);
  if(scope && (input.location!==scope || !["staff","vendor"].includes(input.role))) {
    throw new AppError("Invite staff or vendors to your assigned location.",403,"ACCESS");
  }
  if (integrationsMode() !== "live") throw new AppError("Team invitations use your configured Supabase mail setup.",409);
  const db = admin();
  if (input.location && (await recordById(db,input.location)).kind !== "location") throw new AppError("Choose a valid location.");
  if (input.role === "customer" && (!input.customer || (await recordById(db,input.customer)).kind !== "customer")) {
    throw new AppError("Choose the contact to link to this account.");
  }
  const url = process.env.APP_URL;
  if (!url) throw new AppError("Configure APP_URL before inviting team members.",503);
  const result = await db.auth.admin.inviteUserByEmail(input.email,{redirectTo:new URL("/auth/callback",url).href,
    data:{display_name:input.name}});
  if (result.error || !result.data.user) throw new AppError("Supabase could not invite this address. Check the project’s auth settings.",502);
  must(await db.from("app_profiles").insert({id:result.data.user.id,name:input.name,role:input.role,
    location_id:input.location ?? null,customer_id:input.role === "customer" ? input.customer : null}));
  return {status:"invited"};
}

function detectFile(bytes:Uint8Array) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (Buffer.from(bytes.subarray(0,8)).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (Buffer.from(bytes.subarray(0,4)).toString() === "RIFF" && Buffer.from(bytes.subarray(8,12)).toString() === "WEBP") return "image/webp";
  if (Buffer.from(bytes.subarray(0,5)).toString() === "%PDF-") return "application/pdf";
  return "";
}

export async function uploadFile(file:File,id:string|undefined,profile:Profile|undefined,token?:string,step?:number) {
  if (!file.size || file.size > 4*1024*1024) throw new AppError("Choose a file smaller than 4 MB.");
  const db = admin();
  let row:AppRecord;
  if (token) {
    row = await portalRecord(db,token);
    if (!["request","ticket"].includes(row.kind) || !["new","triaged","accepted","scheduled","in_progress"].includes(row.status)) {
      throw new AppError("This request is closed to photo uploads.",403);
    }
  } else {
    if (!id || !profile || profile.role === "customer") throw new AppError("You do not have upload access.",403);
    row = await recordById(db,id);
    assertReader(profile,row);
  }
  const procedure=step===undefined?null:procedureSteps(row.data.procedure_snapshot)[step];
  if(step!==undefined && (procedure?.type!=="photo"||!row.data.procedure_revision||!profile||token||
    ["completed","closed","cancelled"].includes(row.status)))throw new AppError("Choose an editable photo step.",409);
  const assigned=step===undefined?null:procedureEntries(row.data.procedure_owners)[step];
  if(profile?.role==="vendor" && assigned && assigned!==profile.id)throw new AppError("This step has another owner.",403);
  const procedureKey=procedure?String(row.data.procedure_revision)+":"+step:null;
  const existing = must(await db.from("app_files").select("id").eq("record_id",row.id).limit(20));
  if ((existing?.length ?? 0) >= 20) throw new AppError("This item already has 20 attachments.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = detectFile(bytes);
  if (!mime || (token||procedure) && mime==="application/pdf") throw new AppError("Use a JPEG, PNG, or WebP photo." + (token ? "" : " PDF is also supported."));
  const key = row.id + "/" + randomUUID();
  const filename = file.name.replace(/[^a-zA-Z0-9._ -]/g,"_").slice(0,120) || "attachment";
  must(await db.storage.from("app-files").upload(key,bytes,{contentType:mime,upsert:false}));
  if (token) {
    const result=await db.rpc("app_portal_attachment",{p_hash:tokenHash(token),p_record:row.id,p_version:row.version,
      p_path:key,p_filename:filename,p_mime:mime});
    if(result.error)await db.storage.from("app-files").remove([key]);
    return {id:must(result) as string};
  }
  const result=await db.rpc("app_operator_attachment",{p_actor:profile!.id,p_record:row.id,p_version:row.version,
    p_path:key,p_filename:filename,p_mime:mime,p_step:procedureKey});
  if (result.error) await db.storage.from("app-files").remove([key]);
  return {id:must(result) as string};
}

export async function fileDownload(profile:Profile,id:string) {
  const db = admin();
  const file = must(await db.from("app_files").select("record_id,path,filename").eq("id",id).maybeSingle()) as
    {record_id:string;path:string;filename:string}|null;
  if (!file || profile.role === "customer") throw new AppError("File not found.",404);
  assertReader(profile,await recordById(db,file.record_id));
  const {signedUrl} = first(must(await db.storage.from("app-files").createSignedUrl(file.path,90,{download:file.filename})));
  return signedUrl;
}

export async function exportRecords(kind:string,profile:Profile) {
  assertOperator(profile);
  const entity = entityFor(kind);
  const db = admin();
  const columns = entity.fields.map(({key}) => key);
  const lines = [["title","status",...columns].map(csvCell).join(",")];
  for (let index=0;index<10000;index+=500) {
    let query = db.from("app_records").select("*").eq("kind",kind).order("id").range(index,index+499);
    const scope=operatorLocation(profile);
    if (scope) {
      query = query.or("location_id.eq."+scope+",id.eq."+scope);
    }
    const records = must(await query) as AppRecord[];
    for (const row of records.filter((record) => canView(profile,record))) {
      lines.push([row.title,row.status,...entity.fields.map((field) => fieldToDraft(field,row.data[field.key]))].map(csvCell).join(","));
    }
    if (records.length < 500) break;
    if (index === 9500) throw new AppError("This type has more than 10,000 records. Export it from the database instead.");
  }
  return lines.join("\r\n");
}

export async function importRecords(kind:string,source:string,preview:boolean,profile:Profile) {
  assertOperator(profile);
  const entity = entityFor(kind);
  const db = admin();
  const rows = readCsv(source);
  const outcome = [];
  for (const [index,row] of rows.entries()) {
    try {
      const data:Record<string,unknown> = {};
      for (const field of entity.fields) {
        const raw = row[field.key];
        if (raw === undefined || raw === "") continue;
        const value = raw.startsWith("'") && /^[=+\-@]/.test(raw.slice(1)) ? raw.slice(1) : raw;
        data[field.key] = field.type === "lines" || field.type === "references" || field.type==="people" ? JSON.parse(value) as unknown : value;
      }
      const key = stableUuid("import:"+definition.slug+":"+kind+":"+(operatorLocation(profile) ?? "*")+":"+(row.import_key || JSON.stringify(row)));
      const exists = must(await db.from("app_records").select("id").eq("id",key).maybeSingle());
      if (exists) {
        outcome.push({row:index+2,title:row.title,status:"already imported"});
        continue;
      }
      const draft = parse(draftSchema,{id:key,kind,title:row.title,status:row.status||undefined,data});
      const prepared = await prepareRecord(db,draft,undefined,profile);
      if (!preview) await writePrepared(db,prepared,profile,{origin:"csv"});
      outcome.push({row:index+2,title:draft.title,status:preview ? "ready" : "imported"});
    } catch (error) {
      outcome.push({row:index+2,title:row.title,status:"error",detail:error instanceof AppError ? error.message : "Check the CSV values."});
    }
  }
  return outcome;
}

export async function processScheduledRecords() {
  const db = admin();
  const now = new Date();
  const today = now.toISOString().slice(0,10);
  const expired = must(await db.from("app_records").select("*").lte("hold_until",now.toISOString()).limit(25)) as AppRecord[];
  for (const row of expired) {
    if (!entityFor(row.kind).states.includes("expired")) continue;
    const next = await prepareRecord(db,{kind:row.kind,title:row.title,version:row.version,status:"expired"},row);
    try { await writePrepared(db,next,undefined,{origin:"schedule"}); }
    catch (error) { if (!(error instanceof AppError && error.code === "STALE")) throw error; }
  }

  const parents = definition.entities.filter((entity) => entity.key === "preventive" || entity.key === "plan" && definition.slug === "home-service-ops");
  for (const parent of parents) {
    const rows = must(await db.from("app_records").select("*").eq("kind",parent.key).eq("status","active")
      .lte("data->>next_due",today).limit(20)) as AppRecord[];
    for (const row of rows) {
      const due = stringValue(row.data.next_due);
      const interval = typeof row.data.interval_days === "number" ? row.data.interval_days : 30;
      const conversion = parent.conversion?.[0];
      if (!due || !conversion) continue;
      try {
        const kind = conversion.target;
        const id = stableUuid("recurrence:"+row.id+":"+due);
        const existing = must(await db.from("app_records").select("id").eq("id",id).maybeSingle());
        if (!existing) {
          const entity = entityFor(kind);
          const draft:RecordDraft = {id,kind,title:(row.title+" · "+due).slice(0,180),data:Object.fromEntries(
            Object.entries(conversion.copy).map(([destination,source]) => [
              destination,copiedValue(entity,destination,source === "$id" ? row.id : row.data[source]),
            ]),
          )};
          const prepared = await prepareRecord(db,draft);
          await writePrepared(db,prepared,undefined,{origin:"recurring"});
        }
        const nextDue = new Date(Date.parse(due+"T00:00:00Z")+86400000*interval).toISOString().slice(0,10);
        const next = await prepareRecord(db,{kind:row.kind,title:row.title,version:row.version,data:{next_due:nextDue}},row);
        await writePrepared(db,next,undefined,{origin:"schedule"});
      } catch(error) {
        if(!(error instanceof AppError)||!["RELATION","REFERENCE","NOT_FOUND","INPUT","STALE"].includes(error.code??""))throw error;
        if(error.code==="STALE")continue;
        const prior=must(await db.from("app_events").select("id").eq("record_id",row.id).eq("type","preventive_plan_needs_review")
          .eq("detail->>due_on",due).limit(1).maybeSingle());
        if(!prior)must(await db.from("app_events").insert({record_id:row.id,type:"preventive_plan_needs_review",
          detail:{due_on:due,message:"Review the linked property, unit and asset before this plan runs."}}));
      }
    }
  }

  if (definition.slug === "home-service-ops") {
    const invoices = must(await db.from("app_records").select("*").eq("kind","invoice").in("status",["open","overdue"])
      .lte("data->>due_on",today).limit(30)) as AppRecord[];
    for (const row of invoices) {
      if (!row.customer_id || !row.data.due_on) continue;
      if (!["0","7"].includes(String(Math.floor((Date.parse(today)-Date.parse(stringValue(row.data.due_on)))/86400000)))) continue;
      if (row.status === "open" && stringValue(row.data.due_on) < today) {
        const next = await prepareRecord(db,{kind:row.kind,title:row.title,version:row.version,status:"overdue"},row);
        try { await writePrepared(db,next,undefined,{origin:"schedule"}); }
        catch (error) { if (!(error instanceof AppError && error.code === "STALE")) throw error; }
      }
      const contact = await recordById(db,row.customer_id);
      if (contact.data.email) await queueMessage(row,{channel:"email",subject:"Invoice reminder",
        body:"A balance is due on "+row.title+".",link:true,dedup:"invoice:"+row.id+":"+today});
    }
  }
  return {expired:expired.length,maintenanceReminders:await scheduleMaintenanceReminders(),escalations:must(await db.rpc("app_maintenance_run_escalations"))};
}

export async function publishUpdates(row:AppRecord,previous:AppRecord|undefined,profile?:Profile) {
  const eventKinds = definition.slug === "tenant-maintenance" ? ["request","ticket"] : ["event","job","reservation","enrollment"];
  if (previous?.status !== row.status && row.customer_id && eventKinds.includes(row.kind)) {
    try { await queueUpdate(row,"status",undefined,profile&&isOperator(profile)?profile:undefined); }
    catch (error) {
      console.warn("Could not queue status notification", {name:error instanceof Error ? error.name : "unknown"});
    }
  }
}

export async function shareRecord(profile:Profile,id:string) {
  return createPortalLink(profile,id);
}
