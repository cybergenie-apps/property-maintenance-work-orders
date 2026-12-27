import { admin,must } from "./database";
import { numberValue,stringValue,type AppRecord,type Profile } from "./model";
import { assertOperator,assertReader,recordById } from "./records";
import { AppError } from "./validation";

export async function maintenanceRecord(profile:Profile,id:string) {
  assertOperator(profile);
  const row=await recordById(admin(),id);
  assertReader(profile,row);
  return row;
}

export async function tenantAccount(profile:Profile,id:string) {
  assertOperator(profile);
  const db=admin();
  const selected=await recordById(db,id);
  if(!["unit","customer"].includes(selected.kind))throw new AppError("Choose a tenant or suite.",404);
  if(selected.kind==="unit")assertReader(profile,selected);
  const byUnit=selected.kind==="unit";
  const scope=profile.role==="staff"?profile.location_id:null;
  // Suite assignments and recorded tenancies remain part of property history after archiving.
  if (!byUnit && scope && selected.location_id!==scope) {
    const relationships = must(await db.from("app_records").select("id")
      .eq("location_id",scope).eq("customer_id",id).in("kind",["unit","occupancy"]).limit(1));
    if (!relationships?.length) throw new AppError("This tenant could not be found.",404);
  }
  let occupancyQuery=db.from("app_records").select("*").eq("kind","occupancy").order("data->>move_in",{ascending:false}).order("id");
  let workQuery=db.from("app_records").select("*").in("kind",["request","ticket"]).order("created_at",{ascending:false}).order("id");
  occupancyQuery=occupancyQuery.eq(byUnit?"parent_id":"customer_id",id);
  workQuery=workQuery.eq(byUnit?"data->>unit":"customer_id",id);
  if(scope) {
    occupancyQuery=occupancyQuery.eq("location_id",scope);
    workQuery=workQuery.eq("location_id",scope);
  }
  const [occupancyResult,workResult]=await Promise.all([occupancyQuery.limit(251),workQuery.limit(251)]);
  const occupancy=(must(occupancyResult) as AppRecord[]).slice(0,250);
  const work=(must(workResult) as AppRecord[]).slice(0,250);
  const suiteContacts = new Set([selected.customer_id,...occupancy.map(row=>row.customer_id)]);
  const workContacts = work.map(row=>row.customer_id);
  const contacts=byUnit?[...new Set([...suiteContacts,...workContacts]
    .filter((value):value is string=>!!value))]:[selected.id];
  const units=[...new Set(occupancy.map(row=>row.parent_id).filter((value):value is string=>!!value))];
  const properties=[...new Set([...occupancy,...work].map(row=>row.location_id).filter((value):value is string=>!!value))];
  const linked=new Map<string,AppRecord>();
  const ids=[...contacts,...units,...properties];
  for(let offset=0;offset<ids.length;offset+=100) {
    const batch=must(await db.from("app_records").select("*").in("id",ids.slice(offset,offset+100))) as AppRecord[];
    for(const item of batch)linked.set(item.id,item);
  }
  if (byUnit && scope) {
    for (const contact of contacts) {
      if (!suiteContacts.has(contact) && linked.get(contact)?.location_id!==scope) linked.delete(contact);
    }
  }
  const billable=work.filter(row=>row.kind==="ticket"&&row.data.billable===true).map(row=>row.id);
  const posted=new Map<string,number>();
  for(let offset=0;offset<billable.length;offset+=100) {
    const expenses=must(await db.rpc("app_maintenance_billback_totals",{p_orders:billable.slice(offset,offset+100)})) as
      {order_id:string;total:number}[];
    for(const item of expenses)posted.set(item.order_id,item.total);
  }
  return {
    tenants:contacts.flatMap(contact=>{
      const row=linked.get(contact);
      if(row?.kind!=="customer")return [];
      return [{id:row.id,name:row.title,emergency:stringValue(row.data.emergency_contact),
        phone:stringValue(row.data.emergency_phone),insurance:stringValue(row.data.insurance_ends),
        account:stringValue(row.data.billing_reference)}];
    }),
    occupancy:occupancy.map(row=>({id:row.id,tenant:linked.get(row.customer_id??"")?.title??"",suite:byUnit?selected.title:linked.get(row.parent_id??"")?.title??"",
      property:linked.get(row.location_id??"")?.title??"",status:row.status,moveIn:stringValue(row.data.move_in),
      moveOut:stringValue(row.data.move_out),lease:stringValue(row.data.lease_reference),invoice:stringValue(row.data.invoice_reference),
      terms:stringValue(row.data.terms),balance:typeof row.data.account_balance==="number"?row.data.account_balance:null,
      balanceDate:stringValue(row.data.balance_date)})),
    work:work.map(row=>({id:row.id,title:row.title,status:row.status,date:row.created_at,
      tenant:linked.get(row.customer_id??"")?.title??"",property:linked.get(row.location_id??"")?.title??"",
      billback:billable.includes(row.id)?posted.get(row.id)??0:null,
      approved:numberValue(row.data.approved_amount_cents)})),
    limited:(occupancyResult.data?.length??0)>250||(workResult.data?.length??0)>250,
  };
}
export type TenantAccountHistory=Awaited<ReturnType<typeof tenantAccount>>;
