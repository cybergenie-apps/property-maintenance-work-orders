import { admin,must } from "./database";
import { stringValue,type AppRecord,type Profile } from "./model";
import { assertOperator,defaultZone } from "./records";
import { z } from "zod";
import { AppError,parse,toInstant,uuid } from "./validation";

type Row={id:string;title:string;group:string;date:string;status:string;count:number|null;capacity:number|null;value:number;cash:number};
type Metrics={label:string;value:number;money?:boolean}[];
const kinds=["request","ticket","work_cost"];
const paymentReport=false;
export async function businessReport(profile:Profile,query:URLSearchParams) {
  assertOperator(profile);
  const params=parse(z.object({from:z.iso.date(),through:z.iso.date(),location:uuid.or(z.literal("")).default(""),
    detail:z.string().max(180).default("")}),Object.fromEntries(query));
  if(params.through<params.from || Date.parse(params.through)-Date.parse(params.from)>366*86400000)
    throw new AppError("Choose a range of up to 367 calendar days.");
  const date=new Intl.DateTimeFormat("sv-SE",{timeZone:defaultZone,dateStyle:"short"});
  const from=toInstant(params.from+"T00:00",defaultZone);
  const end=new Date(Date.parse(params.through+"T00:00:00Z")+86400000).toISOString().slice(0,10);
  const through=toInstant(end+"T00:00",defaultZone);
  const scope=profile.role==="staff" && profile.location_id ? profile.location_id : params.location;
  const db=admin();
  let select=db.from("app_records").select("*").in("kind",kinds)
    .or("and(starts_at.gte."+from+",starts_at.lt."+through+"),and(created_at.gte."+from+",created_at.lt."+through+"),and(updated_at.gte."+from+",updated_at.lt."+through+")")
    .limit(1000);
  if(scope) select=select.eq("location_id",scope);
  const records=must(await select) as AppRecord[];
  const recordIndex=new Map(records.map(row=>[row.id,row]));
  const balances=new Map<string,number>();
  const inside=(stamp:string|null)=>!!stamp && Date.parse(stamp)>=Date.parse(from) && Date.parse(stamp)<Date.parse(through);
  const reportCash=paymentReport && ["owner","manager"].includes(profile.role);
  if(reportCash) {
    const paymentRows=must(await db.from("app_payments").select("record_id,amount,refunded").in("status",["paid","refunded"])
      .gte("paid_at",from).lt("paid_at",through).limit(1000))??[];
    const additionalIds=[...new Set(paymentRows.map(row=>row.record_id).filter(id=>!recordIndex.has(id)))];
    for(let index=0;index<additionalIds.length;index+=125){
      let query=db.from("app_records").select("*").in("id",additionalIds.slice(index,index+125)).in("kind",kinds);
      if(scope) query=query.eq("location_id",scope);
      for(const row of (must(await query)??[]) as AppRecord[]) recordIndex.set(row.id,row);
    }
    for(const row of paymentRows) if(recordIndex.has(row.record_id)) balances.set(row.record_id,(balances.get(row.record_id)??0)+row.amount-row.refunded);
  }
  const rows:Row[]=[];
  const metrics:Metrics=[];
  const detail=params.detail.trim().toLowerCase();
  const matches=(values:unknown[])=>!detail || values.some(value=>stringValue(value).toLowerCase().includes(detail));
  const metricsSource=Array.from(recordIndex.values());
  let backlog=0,completed=0,onTime=0,missed=0,withoutTarget=0,preventive=0,preventiveDue=0,cost=0,labor=0,reopened=0;
  const ticketIds=records.filter(row=>row.kind==="ticket").map(row=>row.id);
  for(let offset=0;offset<ticketIds.length;offset+=125) {
    const events=must(await db.from("app_events").select("record_id,detail").in("record_id",ticketIds.slice(offset,offset+125))
      .eq("type","status_changed").eq("detail->>from","completed").eq("detail->>to","in_progress")
      .gte("created_at",from).lt("created_at",through).limit(500))??[];
    reopened+=new Set(events.filter(event=>matches([recordIndex.get(event.record_id)?.data.priority])).map(event=>event.record_id)).size;
  }
  for(const row of metricsSource) {
    const order=recordIndex.get(stringValue(row.data.ticket));
    const priority=stringValue(order?.data.priority??row.data.priority)||"Routine";
    if(!matches([priority])) continue;
    const finished=stringValue(row.data.completed_at)||stringValue(row.data.resolved_at);
    const due=stringValue(row.data.resolution_due_at);
    const closed=["completed","closed","resolved","cancelled","declined"].includes(row.status);
    const value=row.kind==="work_cost" && inside(row.created_at) ? row.amount_cents:0;
    if(row.kind==="request" && inside(row.created_at) && !closed) backlog++;
    if(row.kind==="ticket" && inside(finished) && ["completed","closed"].includes(row.status)) completed++;
    if(row.kind==="request" && inside(finished) && ["closed","resolved","completed"].includes(row.status)) {
      if(!due) withoutTarget++;
      else if(Date.parse(finished)<=Date.parse(due)) onTime++;
      else missed++;
    }
    if(row.kind==="ticket" && row.data.preventive && inside(row.starts_at ?? row.created_at)) {
      preventiveDue++;if(row.status==="completed"||row.status==="closed")preventive++;
    }
    cost+=value;
    if(row.kind==="work_cost"&&row.status==="posted"&&row.data.cost_type==="Labor"&&inside(row.starts_at)&&row.starts_at&&row.ends_at)
      labor+=Math.max(0,(Date.parse(row.ends_at)-Date.parse(row.starts_at))/60000);
    rows.push({id:row.id,title:row.title,date:date.format(new Date(row.starts_at??row.created_at)),status:row.status,
      group:priority,count:null,capacity:null,value,cash:0});
  }
  metrics.push({label:"Open requests created",value:backlog},{label:"Completed work orders",value:completed},
    {label:"Requests met target",value:onTime},{label:"Requests missed target",value:missed},
    {label:"Completed with no target",value:withoutTarget},{label:"Preventive visits completed",value:preventive},
    {label:"Preventive visits due",value:preventiveDue},{label:"Reopened work orders",value:reopened},{label:"Posted labor minutes",value:Math.round(labor)},
    {label:"Recorded costs",value:cost,money:true});
  rows.sort((a,b)=>b.date.localeCompare(a.date)||a.title.localeCompare(b.title));
  return {rows,metrics,scopeLimited:records.length>=1000,reportCash};
}
