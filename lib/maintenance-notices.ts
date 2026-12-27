import { z } from "zod";
import { admin,must,type AdminClient } from "./database";
import { portalRecord } from "./intake";
import { queueMessage } from "./messages";
import { numberValue,stringValue,type AppRecord,type MessageRow } from "./model";
import { defaultZone,maintenanceAccountAllowed,recordById } from "./records";
import { AppError,parse } from "./validation";

export async function contactPreference(db:AdminClient,id:string) {
  return must(await db.from("app_maintenance_preferences").select("reminders,rating").eq("record_id",id).maybeSingle());
}
export async function tenantPreferences(input:unknown) {
  const form=parse(z.object({token:z.string().min(32).max(128),enabled:z.boolean().optional(),
    rating:z.number().int().min(1).max(5).optional(),feedback:z.string().trim().max(800).optional()}),input);
  const db=admin();
  const row=await portalRecord(db,form.token);
  if(!["request","ticket"].includes(row.kind))throw new AppError("This request does not have preferences.",404);
  if(form.rating && !["completed","closed","resolved"].includes(row.status))throw new AppError("Feedback is available after completion.");
  if(form.enabled!==undefined)must(await db.from("app_maintenance_preferences").upsert({record_id:row.id,reminders:form.enabled}));
  if(form.rating) {
    must(await db.from("app_maintenance_preferences").upsert({record_id:row.id,rating:form.rating,feedback:form.feedback??""}));
  }
  return {message:form.rating?"Feedback recorded.":"Visit reminder preference saved."};
}
export async function verifyMaintenanceReminder(db:AdminClient,job:MessageRow) {
  if(!job.expected_visit || !job.expected_visit_at)return true;
  const [order,recipient]=await Promise.all([recordById(db,job.expected_visit),recordById(db,job.record_id)]);
  if(!order.location_id || !recipient.customer_id || order.customer_id!==recipient.customer_id ||
    order.location_id!==recipient.location_id || !order.starts_at || order.status!=="scheduled" ||
    Date.parse(order.starts_at)!==Date.parse(job.expected_visit_at) || Date.parse(order.starts_at)<=Date.now() ||
    !order.data.preventive || !(order.id===recipient.id || order.parent_id===recipient.id) ||
    !await maintenanceAccountAllowed(db,order))return false;
  const [property,contact,preferences]=await Promise.all([
    recordById(db,order.location_id),recordById(db,recipient.customer_id),contactPreference(db,recipient.id),
  ]);
  return numberValue(property.data.preventive_reminder_hours)>0 && contact.data.email===job.recipient && preferences?.reminders===true;
}
export async function scheduleMaintenanceReminders() {
  const db=admin();
  const clock=Date.now();
  const orders=must(await db.from("app_records").select("*").eq("kind","ticket").eq("status","scheduled")
    .not("data->>preventive","is",null).gt("starts_at",new Date(clock).toISOString())
    .lte("starts_at",new Date(clock+7*86400000).toISOString()).order("starts_at").limit(100)) as AppRecord[];
  let reminders=0;
  for(const order of orders) {
    if(!order.starts_at||!order.location_id||!order.customer_id)continue;
    const property=await recordById(db,order.location_id);
    const hours=numberValue(property.data.preventive_reminder_hours);
    if(!hours||Date.parse(order.starts_at)-clock>hours*3600000)continue;
    const parent=order.parent_id?await recordById(db,order.parent_id):order;
    const preferences=await contactPreference(db,parent.id);
    if(preferences?.reminders!==true || !parent.customer_id || order.customer_id!==parent.customer_id ||
      order.location_id!==parent.location_id || !await maintenanceAccountAllowed(db,order))continue;
    const contact=await recordById(db,parent.customer_id);
    if(!contact.data.email)continue;
    const key="preventive:"+order.id+":"+order.starts_at;
    if(must(await db.from("app_messages").select("id").eq("dedup_key",key).maybeSingle()))continue;
    const starts=new Intl.DateTimeFormat("en-US",{dateStyle:"full",timeStyle:"short",timeZone:stringValue(property.data.timezone)||defaultZone})
      .format(new Date(order.starts_at));
    await queueMessage(parent,{channel:"email",subject:"Upcoming maintenance visit",body:order.title+" is scheduled for "+starts+".",
      link:true,dedup:key,expectedVisit:order.id,expectedVisitAt:order.starts_at});
    reminders++;
  }
  return reminders;
}
