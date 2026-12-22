import { procedureEntries,procedureSteps,validateProcedureEntry } from "./procedure";
import { propertyForm,savedPropertyForm,validatePropertyAnswers } from "./property-forms";
import { maintenanceWorkTypes } from "./work-types";
import { randomUUID } from "node:crypto";
import { definition as appDefinition } from "./definition";
import { admin, first, must, type AdminClient } from "./database";
import type { AppDefinition, AppRecord, Entity, FieldValue, Profile, RecordData, RecordDraft } from "./model";
import { allowedStates, canView, closedStates, isOperator, numberValue, operatorLocation, stringValue, valueArray } from "./model";
import { AppError, assertZone, fieldToDraft, normalizeDraft, parse, totalAmount, uuid } from "./validation";

export const definition: AppDefinition = appDefinition;
const entities = new Map(definition.entities.map((entity) => [entity.key, entity]));
export const defaultZone = process.env.APP_TIMEZONE ?? "America/Los_Angeles";

export function entityFor(kind: string): Entity {
  const entity = entities.get(kind);
  if (!entity) throw new AppError("This record type is not supported.",404,"NOT_FOUND");
  return entity;
}

export async function recordById(db: AdminClient, id: string) {
  parse(uuid,id);
  return first(must(await db.from("app_records").select("*").eq("id",id).maybeSingle()) as AppRecord | null);
}

export function assertReader(profile: Profile, record: AppRecord) {
  if (!canView(profile,record)) {
    throw new AppError("This record could not be found.",404,"NOT_FOUND");
  }
}

export async function validMaintenanceIds(db:AdminClient,ids:string[]) {
  return new Set(ids.length?must(await db.rpc("app_valid_maintenance_ids",{p_ids:ids})) as string[]:[]);
}

export async function scopedTenantChoices(profile:Profile) {
  const property=operatorLocation(profile);
  if(!property)return undefined;
  return must(await admin().rpc("app_property_tenant_choices",{p_property:property})) as {id:string;title:string}[];
}

export function assertOperator(profile: Profile) {
  if (!isOperator(profile)) throw new AppError("This action requires a staff account.",403,"ACCESS");
}

export function assertManager(profile: Profile) {
  if (profile.role !== "owner" && profile.role !== "manager") throw new AppError("This action requires a manager.",403,"ACCESS");
}

export const vendorFields = new Set(["starts_at","ends_at","resolution","procedure_results","completion_answers"]);
export const vendorStatuses = new Set(["scheduled","in_progress","completed"]);

type Prepared = {
  row: Omit<AppRecord,"created_at"|"updated_at">;
  resources: string[];
  quantity: number;
  credit: string | null;
};

function referenceId(value: unknown) {
  return typeof value === "string" && value ? parse(uuid,value) : null;
}

async function referenceRecords(db: AdminClient, entity: Entity, data: RecordData) {
  const linked = entity.fields.flatMap((field) => {
    if (!field.target) return [];
    const ids = field.type === "references" ? valueArray(data[field.key]) : [referenceId(data[field.key])].filter((id):id is string => !!id);
    return ids.map((id) => ({id,kind:field.target!}));
  });
  const ids = [...new Set(linked.map((link) => link.id))];
  if (!ids.length) return new Map<string, AppRecord>();
  const rows = must(await db.from("app_records").select("*").in("id",ids)) as AppRecord[];
  const byId = new Map(rows.map((row) => [row.id,row]));
  if (linked.some(({id,kind}) => byId.get(id)?.kind !== kind)) {
    throw new AppError("A selected item is missing or is the wrong type.");
  }
  return byId;
}

async function timezoneFor(db: AdminClient, entity: Entity, draft: RecordDraft, previous?: AppRecord) {
  const location = referenceId(draft.data?.location ?? previous?.data.location);
  if (location) {
    const row = await recordById(db,location);
    if (row.kind !== "location") throw new AppError("Select a valid location.");
    return assertZone(stringValue(row.data.timezone) || defaultZone);
  }
  const reserve = entity.reserve;
  const occurrence = reserve?.occurrence && referenceId(draft.data?.[reserve.occurrence] ?? previous?.data[reserve.occurrence]);
  if (occurrence) {
    const row = await recordById(db,occurrence);
    return assertZone(stringValue(row.data.timezone) || defaultZone);
  }
  return assertZone(stringValue(previous?.data.timezone) || defaultZone);
}

function validScheduledTime(start: string | null, end: string | null) {
  if (!start || !end || Date.parse(end) <= Date.parse(start)) {
    throw new AppError("Enter a start and an end time in the correct order.");
  }
}

async function tourPrice(db: AdminClient, data: RecordData, departure: AppRecord, refs: Map<string,AppRecord>) {
  const activityId = stringValue(departure.data.activity);
  const tier = refs.get(stringValue(data.tier));
  const addons = valueArray(data.addons).map((id) => refs.get(id)!);
  if ([tier,...addons].some((item) => item && (item.status !== "active" || item.data.activity !== activityId))) {
    throw new AppError("Select ticket tiers and add-ons for this activity.");
  }
  const perPerson = tier ? numberValue(tier.data.amount) : numberValue(departure.data.amount);
  const qty = numberValue(data.quantity);
  const subtotal = perPerson * qty + addons.reduce((sum,item) => sum + numberValue(item.data.amount),0);
  const code = stringValue(data.coupon).trim().toUpperCase();
  if (code) {
    const candidates = must(await db.from("app_records").select("*").eq("kind","coupon")
      .eq("status","active").eq("data->>code",code).limit(20)) as AppRecord[];
    const today = new Date().toISOString().slice(0,10);
    const coupon = candidates.find((item) => (!item.data.activity || item.data.activity === activityId) &&
      (!item.data.expires_on || stringValue(item.data.expires_on) >= today));
    if (!coupon) throw new AppError("This coupon is unavailable for the departure.");
    data.discount = Math.round(subtotal * numberValue(coupon.data.percent) / 100) + numberValue(coupon.data.amount);
  }
  data.tax_percent = numberValue(departure.data.tax_percent);
  data.fees = numberValue(departure.data.fees);
  return totalAmount(data,subtotal);
}

function selectedResources(data: RecordData, key?: string) {
  if (!key) return [];
  const single = data[key];
  return typeof single === "string" ? [single] : valueArray(single);
}

export async function prepareRecord(
  db: AdminClient,
  draft: RecordDraft,
  previous?: AppRecord,
  profile?: Profile,
): Promise<Prepared> {
  const entity = entityFor(draft.kind);
  const status = draft.status ?? previous?.status ?? entity.states[0];
  if (!entity.states.includes(status) || (previous && !allowedStates(entity,previous.status).includes(status))) {
    throw new AppError("This status change is not available.",409,"STATUS");
  }
  if (profile) {
    if (previous) assertReader(profile,previous);
    if (profile.role === "vendor") {
      if (!previous || previous.kind !== "ticket" || !vendorStatuses.has(status) ||
        Object.keys(draft.data ?? {}).some((key) => !vendorFields.has(key)) || draft.title !== previous.title) {
        throw new AppError("Vendors can update scheduling and completion on assigned work orders.",403,"ACCESS");
      }
    } else assertOperator(profile);
    if(["maintenance_label","routing_rule"].includes(entity.key))assertManager(profile);
    if (entity.key === "ticket" && previous?.status !== status && status === "approved") assertManager(profile);
  }
  if (profile && previous?.kind === "pass" && previous.status !== status && ["active","paused","ended"].includes(status)) {
    const subscription = must(await db.from("app_payments").select("id").eq("record_id",previous.id)
      .not("provider_subscription","is",null).eq("status","paid").limit(1));
    if (subscription?.length) throw new AppError("Use the subscription controls for a Stripe-managed membership.",409,"PAYMENT");
  }
  const input: RecordDraft = { ...draft, data: { ...draft.data } };
  const profileLocation = profile && operatorLocation(profile);
  if (profileLocation && entity.key === "location" && previous?.id !== profileLocation) {
    throw new AppError("Choose your assigned location.",403,"ACCESS");
  }
  if (profileLocation && !previous && entity.fields.some((field) => field.key === "location") && !input.data?.location) {
    input.data = {...input.data, location:profileLocation};
  }
  const zone = await timezoneFor(db,entity,input,previous);
  const data = normalizeDraft(entity,input,zone,previous);
  if(profile&&entity.key==="location"&&(data.require_closeout_signoff===true)!==(previous?.data.require_closeout_signoff===true))
    assertManager(profile);
  if (entity.key === "coupon" && data.code) data.code = stringValue(data.code).trim().toUpperCase();
  const references = await referenceRecords(db,entity,data);
  const previousRefIds = new Set(entity.fields.filter(field=>field.target).flatMap(field=>{
    const value=previous?.data[field.key];
    return typeof value==="string"?[value]:valueArray(value);
  }));
  for (const link of references.values()) {
    if (link.status === "archived" && !previousRefIds.has(link.id)) throw new AppError("A selected item is archived.");
    if (profileLocation && link.kind !== "customer" && (link.kind === "location" ? link.id !== profileLocation :
      link.location_id && link.location_id !== profileLocation)) {
      throw new AppError("Choose records at your assigned location.",403,"ACCESS");
    }
  }

  const reserve = entity.reserve;
  const occurrence = reserve?.occurrence ? references.get(stringValue(data[reserve.occurrence])) : undefined;
  const parentId = entity.parent ? referenceId(data[entity.parent]) : null;
  const parent = parentId ? references.get(parentId) : undefined;
  if (entity.key === "ticket" && parent?.kind === "request" && !data.unit && parent.data.unit) {
    data.unit = parent.data.unit;
  }
  const unit = references.get(stringValue(data.unit));
  const location = entity.key === "location" ? previous?.location_id ?? null :
    occurrence?.location_id ?? referenceId(data.location) ?? parent?.location_id ?? unit?.location_id ??
    profileLocation ?? (entity.key === "customer" ? previous?.location_id ?? null : null);
  const customer = referenceId(data.customer) ?? (parent ? parent.customer_id :
    entity.key==="customer"||Object.hasOwn(input.data??{},"customer")?null:previous?.customer_id??null);
  const changedContext=!previous||previous.parent_id!==parentId||previous.customer_id!==customer||
    previous.location_id!==location||previous.data.unit!==data.unit;
  if(changedContext&&(
    unit&&unit.location_id!==location ||
    entity.key==="ticket"&&parent&&(parent.location_id!==location||parent.customer_id!==customer||
      !!parent.data.unit&&parent.data.unit!==data.unit) ||
    entity.key==="work_cost"&&parent&&(parent.location_id!==location||!!customer&&customer!==parent.customer_id) ||
    entity.key==="occupancy"&&parent&&parent.location_id!==location
  ))throw new AppError("Choose linked records with matching property and tenant context.",409,"RELATION");
  for(const field of ["asset","preventive","vendor","team","procedure"]) {
    const link=references.get(stringValue(data[field]));
    if(link?.location_id&&link.location_id!==location&&
      (!previous||previous.data[field]!==data[field]||previous.location_id!==location)) {
      throw new AppError("Choose linked records at the same property.",409,"RELATION");
    }
  }
  if (profileLocation && entity.key !== "location" && location !== profileLocation) {
    throw new AppError("Choose your assigned location.",403,"ACCESS");
  }
  if (profileLocation && customer && (!previous || customer !== previous.customer_id || location !== previous.location_id ||
    parentId!==previous.parent_id || entity.key==="occupancy"&&previous.status==="archived"&&status!=="archived")) {
    const allowed=must(await db.rpc("app_property_contact_ids",{p_property:profileLocation,p_customers:[customer]})) as string[];
    if(!allowed.includes(customer))throw new AppError("Choose a tenant associated with your assigned property.",403,"ACCESS");
  }
  if (location && entity.fields.some((field) => field.key === "location")) {
    data.location = location;
    if (zone === defaultZone && occurrence?.data.timezone) data.timezone = occurrence.data.timezone;
  }
  if(["request","ticket"].includes(entity.key)&&data.work_type) {
    const inherited=parent?.kind==="request"&&parent.location_id===location&&parent.data.work_type===data.work_type;
    const preserved=!!previous&&previous.location_id===location&&previous.data.work_type===data.work_type;
    if(!inherited&&!preserved) {
      const property=location?(references.get(location)??await recordById(db,location)):null;
      if(!maintenanceWorkTypes(property?.data.work_types).includes(stringValue(data.work_type)))
      throw new AppError("Choose a work type configured for this property.",400,"WORK_TYPE");
    }
  }
  if (customer && entity.fields.some((field) => field.key === "customer")) data.customer = customer;

  const team=entity.key==="ticket"?references.get(stringValue(data.team)):undefined;
  if(team && (team.location_id!==location||team.status!=="active") && previous?.data.team!==team.id)
    throw new AppError("Choose an active team at this property.");
  const assignee = referenceId(data.assignee)??team?.assignee_id??null;
  if(entity.key==="ticket" || entity.key==="maintenance_team") {
    const changed=!previous || previous.data.team!==data.team || JSON.stringify(previous.data.helpers)!==JSON.stringify(data.helpers);
    const members=entity.key==="maintenance_team"?valueArray(data.members):changed?
      [...new Set([...valueArray(data.helpers),...valueArray(team?.data.members)])]:valueArray(previous?.data.helper_ids);
    if(members.length) {
      const profiles=must(await db.from("app_profiles").select("id,role,active,location_id").in("id",members))??[];
      if(members.some(id=>!profiles.some(person=>person.id===id && person.active && person.role!=="customer" &&
        (!person.location_id||person.location_id===location)))) throw new AppError("Choose active people assigned to this property.");
    }
    if(entity.key==="ticket") data.helper_ids=members.filter(id=>id!==assignee);
  }
  if (assignee && !(entity.key==="work_cost"&&previous?.assignee_id===assignee)) {
    const assigneeProfile = must(await db.from("app_profiles").select("id,role,active,location_id").eq("id",assignee).maybeSingle()) as Profile | null;
    if (!assigneeProfile?.active || assigneeProfile.role === "customer" ||
      (assigneeProfile.location_id && location && assigneeProfile.location_id !== location)) {
      throw new AppError("Select an active team member who can access this location.");
    }
  }

  if (entity.key === "ticket" && status === "approved" && previous?.status !== "approved") {
    data.approved_at = new Date().toISOString();
    data.approved_by = profile?.name ?? "Operator";
    data.approved_amount_cents = numberValue(data.estimate);
  }
  if (entity.key === "ticket" && ["scheduled","in_progress","completed","closed"].includes(status) &&
    numberValue(data.estimate) > 0 && numberValue(data.approved_amount_cents) < numberValue(data.estimate)) {
    throw new AppError("Approve the estimate before scheduling or completing this work.",409,"APPROVAL");
  }
  if (previous?.status !== status && ["closed","completed","complete"].includes(status)) {
    data.completed_at = status==="closed" && previous?.status==="completed" && previous.data.completed_at
      ? previous.data.completed_at : new Date().toISOString();
  }

  if (entity.key==="ticket" && parent && !["accepted","resolved"].includes(parent.status)) {
    throw new AppError("Accept the maintenance request before creating its work orders.",409,"APPROVAL");
  }
  if(entity.key==="maintenance_label"&&!entityFor(stringValue(data.target)).states.includes(stringValue(data.stage)))
    throw new AppError("Use an existing status key for that workflow.");
  if(entity.key==="location") {
    propertyForm(data.request_questions);
    propertyForm(data.completion_questions);
    const configured=maintenanceWorkTypes(data.work_types).join("\n");
    if(profile&&configured!==stringValue(previous?.data.work_types))assertManager(profile);
    data.work_types=configured;
  }
  if(entity.key==="ticket" && location) {
    const property=previous?.data.completion_schema?null:await recordById(db,location);
    const questions=previous?.data.completion_schema?savedPropertyForm(previous.data.completion_schema):
      propertyForm(property?.data.completion_questions);
    if(questions.length) {
      data.completion_schema=JSON.stringify(questions);
      data.completion_answers=JSON.stringify(validatePropertyAnswers(questions,draft.data?.completion_answers??previous?.data.completion_answers,
        ["completed","closed"].includes(status)));
    }
  }
  if(entity.key==="procedure")procedureSteps(data.procedure_steps);
  if(entity.key==="ticket"&&!data.procedure&&previous?.data.procedure_snapshot)
    throw new AppError("Keep the saved procedure on the work order to preserve its evidence.");
  if(entity.key==="ticket"&&data.procedure) {
    const template=references.get(stringValue(data.procedure));
    const changed=!previous||previous.data.procedure!==data.procedure;
    if(changed) {
      if(previous) {
        data.procedure_results="[]";
        data.procedure_owners="[]";
      }
      data.procedure_snapshot=stringValue(template?.data.procedure_steps);
      data.procedure_revision=template?template.id+":"+template.version:null;
    }
    const steps=procedureSteps(data.procedure_snapshot);
    const answers=procedureEntries(data.procedure_results);
    const owners=procedureEntries(data.procedure_owners);
    const assignees=[assignee,...valueArray(data.helper_ids)];
    if(owners.some(owner=>owner&&!assignees.includes(owner)))throw new AppError("A step owner must be assigned to this work order.");
    if(profile?.role==="vendor") {
      const earlier=procedureEntries(previous?.data.procedure_results);
      if(steps.some((_,index)=>owners[index]&&owners[index]!==profile.id&&(answers[index]??"")!==(earlier[index]??"")))
        throw new AppError("Update only steps assigned to you.",403);
    }
    const evidence=previous?.id?must(await db.from("app_files").select("procedure_step").eq("record_id",previous.id)
      .not("procedure_step","is",null).limit(20))??[]:[];
    if(steps.some((step,index)=>!validateProcedureEntry(step,answers[index]??"")))throw new AppError("Check the procedure answers.");
    if(["completed","closed"].includes(status)&&steps.some((step,index)=>step.required&&(step.type==="photo"?
      !evidence.some(file=>file.procedure_step===data.procedure_revision+":"+index):!answers[index]?.trim())))
      throw new AppError("Complete every required procedure result before closing.",409,"PROCEDURE");
  }
  if(entity.key==="occupancy" && status==="ended" && !data.move_out) throw new AppError("Set the move-out date to end this occupancy.");
  if(entity.key==="occupancy" && references.get(stringValue(data.unit))?.data.unit_type==="Shared area")
    throw new AppError("Shared areas do not have occupants.");
  if (entity.key==="occupancy" && data.move_out && stringValue(data.move_out)<stringValue(data.move_in)) {
    throw new AppError("Move-out must be on or after move-in.");
  }
  if (entity.key==="work_cost" && data.cost_type==="Labor" && data.starts_at && data.ends_at) {
    const minutes=(Date.parse(stringValue(data.ends_at))-Date.parse(stringValue(data.starts_at)))/60000;
    if (minutes<=0) throw new AppError("Enter the labor start and stop times in the correct order.");
    data.amount=Math.round(minutes/60*numberValue(data.rate));
  }
  const start = occurrence?.starts_at ?? (stringValue(data.starts_at) || null);
  const end = occurrence?.ends_at ?? (stringValue(data.ends_at) || null);
  if (end) validScheduledTime(start,end);
  const reserves = !!reserve?.states.includes(status);
  const requestedResources = [
    ...selectedResources(data,reserve?.resources),
    ...selectedResources(data,reserve?.resource),
    ...selectedResources(occurrence?.data ?? {},reserve?.inheritResources),
    ...(occurrence ? [occurrence.id] : []),
  ];
  const resources = reserves ? [...new Set(requestedResources)] : [];
  const qty = reserve?.quantity ? numberValue(data[reserve.quantity]) : 1;
  if (reserves || ["departure","session"].includes(entity.key) && status === "open" ||
    entity.key === "ticket" && status === "scheduled") validScheduledTime(start,end);
  if (reserves && entity.key === "event" && !resources.length) {
    throw new AppError("Choose at least one venue space to hold this date.");
  }
  if (reserves && entity.key === "job" && !resources.length && !assignee) {
    throw new AppError("Choose a technician or team member to schedule this job.");
  }
  if (reserves && occurrence && occurrence.status !== "open" &&
    (!previous || previous.parent_id !== occurrence.id || closedStates.has(previous.status) || previous.status === "waitlisted")) {
    throw new AppError("This session or departure is closed to new bookings.");
  }
  if (reserves && occurrence && (!previous || previous.status === "waitlisted") && start && Date.parse(start) <= Date.now()) {
    throw new AppError("Choose a future time.");
  }
  if (entity.key === "event" && resources.length) {
    const guests = numberValue(data.guests);
    const roomLimit = resources.reduce((sum,id) => sum + numberValue(references.get(id)?.data.guest_capacity),0);
    if (roomLimit && guests > roomLimit) throw new AppError("The selected spaces do not fit this group.");
  }
  if (entity.key === "session" && data.room &&
    numberValue(references.get(stringValue(data.room))?.data.guest_capacity) < numberValue(data.capacity)) {
    throw new AppError("The session capacity exceeds the room limit.");
  }
  if (entity.key === "reservation" && status === "checked_in" && data.waiver_required && !data.waiver_signed) {
    throw new AppError("A signed waiver is required before check-in.",409,"WAIVER");
  }

  let amount = totalAmount(data);
  if (entity.key === "reservation" && occurrence && numberValue(data.amount) === 0) {
    const changedTerms = !previous || ["quantity","departure","tier","addons","coupon"].some((key) =>
      JSON.stringify(previous.data[key]) !== JSON.stringify(data[key]));
    amount = changedTerms ? await tourPrice(db,data,occurrence,references) : previous!.amount_cents;
  }
  if (entity.key === "enrollment" && occurrence && !data.pass && numberValue(data.amount) === 0) amount = occurrence.amount_cents;
  if (numberValue(data.deposit) > amount) throw new AppError("The deposit cannot exceed the total.");

  if (previous?.data.signed_name &&
    ["amount","line_items","tax_percent","fees","discount","deposit","contract","notes","starts_at","ends_at","guests","spaces","menus","package"]
      .some((key) => JSON.stringify(data[key]) !== JSON.stringify(previous.data[key]))) {
    throw new AppError("The terms of an accepted proposal are locked. Create a revised copy for new terms.",409,"SIGNATURE");
  }
  if (previous && amount !== previous.amount_cents) {
    const charge = must(await db.from("app_payments").select("id").eq("record_id",previous.id)
      .in("status",["open","paid","issue"]).limit(1)) as {id:string}[];
    if (charge.length) throw new AppError("Resolve the existing payment before changing this total.",409,"PAYMENT");
  }
  const holding = !!reserve?.holding?.includes(status);
  const holdUntil = holding ? (previous?.hold_until ?? new Date(Date.now() + (reserve?.minutes ?? 30) * 60000).toISOString()) : null;

  return {
    row: {
      id: previous?.id ?? draft.id ?? randomUUID(),kind:entity.key,title:draft.title,status,data,
      customer_id:customer,location_id:location,parent_id:parentId,assignee_id:assignee,
      starts_at:start,ends_at:end,hold_until:holdUntil,amount_cents:amount,version:draft.version ?? (previous?.version ?? 0),
    },
    resources,quantity:qty,credit:entity.key === "enrollment" && reserves && customer && data.pass
      ? referenceId(data.pass) : null,
  };
}

export async function writePrepared(db: AdminClient, prepared: Prepared, profile?: Profile, event: RecordData = {}) {
  return first(must(await db.rpc("app_write_record",{
    p_actor:profile?.id ?? null,p_row:prepared.row,p_resources:prepared.resources,
    p_quantity:prepared.quantity,p_credit:prepared.credit,p_event:event,
    p_role:profile?.role??null,p_location:profile?.location_id??null,
  })) as AppRecord | AppRecord[]);
}

export async function saveRecord(draft: RecordDraft, profile: Profile) {
  const db = admin();
  const previous = draft.id ? await recordById(db,draft.id) : undefined;
  if (previous && previous.kind !== draft.kind) throw new AppError("This record type cannot change.");
  if (previous && draft.version === undefined) throw new AppError("Refresh this record before changing it.",409,"STALE");
  const prepared = await prepareRecord(db,draft,previous,profile);
  return writePrepared(db,prepared,profile);
}

export async function listWorkspace(profile: Profile) {
  const db = admin();
  let query = db.from("app_records").select("*").order("created_at",{ascending:false}).limit(1000);
  if(profile.role==="vendor") {
    const work=must(await db.rpc("app_vendor_work",{p_actor:profile.id})) as AppRecord[];
    return work.map(row=>visibleRecord(profile,row));
  }
  if (profile.role === "customer") {
    if (!profile.customer_id) return [];
    query = query.or("customer_id.eq." + profile.customer_id + ",id.eq." + profile.customer_id);
  }
  const scope = operatorLocation(profile);
  if (scope) {
    query = query.or("location_id.eq." + scope + ",id.eq." + scope);
  }
  let rows = must(await query) as AppRecord[];
  if(profile.role==="customer") {
    const allowed=await validMaintenanceIds(db,rows.map(row=>row.id));
    rows=rows.filter(row=>allowed.has(row.id));
  }
  if(scope&&!rows.some(row=>row.id===scope))rows.push(await recordById(db,scope));
  return rows.filter(row=>canView(profile,row)).map((row) => visibleRecord(profile,row));
}

export function visibleRecord(profile: Profile,row:AppRecord):AppRecord {
  if (isOperator(profile)) return row;
  const fields = profile.role === "vendor" ? new Set([
    ...entityFor(row.kind).expose ?? [],"entry_notes","availability","resolution","procedure_snapshot","procedure_revision","procedure_results","procedure_owners","completion_schema","completion_answers","timezone",
  ]) : new Set([...entityFor(row.kind).expose ?? [],"payment_status","paid_cents","timezone"]);
  if (row.kind === "customer") fields.add("email");
  return {...row, data:Object.fromEntries(Object.entries(row.data).filter(([key]) => fields.has(key)))};
}

export function draftFor(entity: Entity, kind: string, data: Record<string, FieldValue>, title: string): RecordDraft {
  return {kind,title,data:Object.fromEntries(
    entity.fields.filter((field) => data[field.key] !== undefined)
      .map((field) => [field.key,fieldToDraft(field,data[field.key])]),
  )};
}

export function copiedValue(target: Entity, destination: string, value: FieldValue): FieldValue | unknown {
  const field = target.fields.find((candidate) => candidate.key === destination);
  return field ? fieldToDraft(field,field.type === "references" && typeof value === "string" ? [value] : value) : value;
}
