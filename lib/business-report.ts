import { admin,must } from "./database";
import { operatorLocation,stringValue,type AppRecord,type Profile } from "./model";
import { assertOperator,assertReader,defaultZone,recordById } from "./records";
import { z } from "zod";
import { AppError,parse,toInstant,uuid } from "./validation";

const metricLabels={
  backlog:"Current request backlog",opened:"Requests opened",completed:"Completed work orders",
  met:"Requests met target",missed:"Requests missed target",unknown:"Resolved without a target",
  preventive:"Preventive visits due",preventiveDone:"Preventive visits completed",
  reopened:"Reopened work orders",labor:"Posted labor minutes",cost:"Posted costs",
} as const;
type Metric=keyof typeof metricLabels;
type Evidence={item:AppRecord;priority:string;reopened_at:string|null};
type ReportRow={id:string;title:string;location:string;group:string;date:string;status:string;values:Partial<Record<Metric,number>>};

export async function businessReport(profile:Profile,query:URLSearchParams) {
  assertOperator(profile);
  const params=parse(z.object({from:z.iso.date(),through:z.iso.date(),location:uuid.or(z.literal("")).default(""),
    detail:z.string().max(180).default("")}),Object.fromEntries(query));
  if(params.through<params.from || Date.parse(params.through)-Date.parse(params.from)>366*86400000)
    throw new AppError("Choose a range of up to 367 calendar days.");
  const assigned=operatorLocation(profile);
  if(assigned && params.location && params.location!==assigned)throw new AppError("Choose your assigned property.",403,"ACCESS");
  const scope=assigned??params.location;
  const db=admin();
  let zone=defaultZone;
  if(scope) {
    const property=await recordById(db,scope);
    assertReader(profile,property);
    if(property.kind!=="location") throw new AppError("Choose a property.");
    zone=stringValue(property.data.timezone)||zone;
  }
  const formatter=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"});
  const from=toInstant(params.from+"T00:00",zone);
  const nextDay=new Date(Date.parse(params.through+"T00:00Z")+86400000).toISOString().slice(0,10);
  const through=toInstant(nextDay+"T00:00",zone);
  const selected:Evidence[]=[];
  for(let offset=0;;offset+=500) {
    const chunk=must(await db.rpc("app_maintenance_report_rows",{p_property:scope||null,p_from:from,p_through:through})
      .range(offset,offset+499)) as Evidence[];
    selected.push(...chunk);
    if(chunk.length<500)break;
  }
  const start=Date.parse(from),end=Date.parse(through);
  const inside=(stamp:string|null)=>stamp!==null && Date.parse(stamp)>=start && Date.parse(stamp)<end;
  const totals=new Map<Metric,number>();
  const daily=new Map<string,{date:string;opened:number;completed:number;labor:number;cost:number}>();
  const rows:ReportRow[]=[];
  const priorityFilter=params.detail.trim().toLowerCase();
  for(const {item:row,priority,reopened_at:reopened} of selected) {
    if(priorityFilter && !priority.toLowerCase().includes(priorityFilter))continue;
    const completion=stringValue(row.data.completed_at);
    const target=stringValue(row.data.resolution_due_at);
    const visit=row.starts_at??row.created_at;
    const posted=stringValue(row.data.posted_at)||row.created_at;
    const values:ReportRow["values"]={};
    if(row.kind==="request") {
      if(!["resolved","declined","cancelled"].includes(row.status))values.backlog=1;
      if(inside(row.created_at))values.opened=1;
      if(row.status==="resolved"&&inside(completion))values[!target?"unknown":Date.parse(completion)<=Date.parse(target)?"met":"missed"]=1;
    } else if(row.kind==="ticket") {
      const done=["completed","closed"].includes(row.status);
      if(done&&inside(completion))values.completed=1;
      if(reopened)values.reopened=1;
      if(row.data.preventive&&row.status!=="cancelled"&&inside(visit)) {
        values.preventive=1;
        if(done)values.preventiveDone=1;
      }
    } else if(row.status==="posted") {
      if(inside(posted))values.cost=row.amount_cents;
      if(row.data.cost_type==="Labor"&&row.starts_at&&row.ends_at&&inside(row.starts_at)) {
        values.labor=(Date.parse(row.ends_at)-Date.parse(row.starts_at))/60000;
      }
    }
    if(!Object.keys(values).length)continue;
    for(const [metric,amount] of Object.entries(values) as [Metric,number][]) {
      totals.set(metric,(totals.get(metric)??0)+amount);
    }
    for(const [key,stamp] of [["opened",row.created_at],["completed",completion],["labor",row.starts_at],["cost",posted]] as const) {
      const value=values[key];
      if(value===undefined||!stamp)continue;
      const day=formatter.format(Date.parse(stamp));
      const bucket=daily.get(day)??{date:day,opened:0,completed:0,labor:0,cost:0};
      bucket[key]+=value;
      daily.set(day,bucket);
    }
    const date=row.kind==="work_cost"?(values.cost!==undefined?posted:visit):
      values.completed||values.met||values.missed||values.unknown?completion:reopened||visit;
    rows.push({id:row.id,title:row.title,location:row.location_id??"",group:priority,
      date:formatter.format(Date.parse(date)),status:row.status,values});
  }
  const metrics=(Object.keys(metricLabels) as Metric[]).map(key=>({
    key,label:metricLabels[key],value:totals.get(key)??0,money:key==="cost",
  }));
  rows.sort((a,b)=>b.date.localeCompare(a.date)||a.title.localeCompare(b.title));
  return {rows,metrics,trend:[...daily.values()].sort((a,b)=>a.date.localeCompare(b.date)),zone};
}

export type MaintenanceReport=Awaited<ReturnType<typeof businessReport>>;
