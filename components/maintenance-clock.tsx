"use client";
import { useEffect,useRef,useState } from "react";
import type { AppRecord } from "@/lib/model";
import { numberValue,workCostMatches } from "@/lib/model";
import { displayDate,Failure,Money,messageOf,requestJson } from "./ui";

type Timer={id:string;started_at:string;stopped_at:string|null;recovery?:boolean};
export function MaintenanceClock({record,records,zone,showCosts,reload}:{
  record:AppRecord;records:AppRecord[];zone:string;showCosts:boolean;reload:()=>Promise<unknown>;
}) {
  const [timer,setTimer]=useState<Timer|null>();
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const key=useRef<string|undefined>(undefined);
  useEffect(()=>{
    let current=true;
    requestJson<Timer|null>("maintenance/clock?id="+record.id)
      .then(row=>{if(current)setTimer(row);}).catch(error=>{if(current)setError(messageOf(error));});
    return ()=>{current=false;};
  },[record.id]);
  async function change() {
    setBusy(true);setError("");setNotice("");
    try {
      key.current??=crypto.randomUUID();
      const result=await requestJson<Timer>("maintenance/clock",{id:record.id,request:timer?.id??key.current,action:timer?"stop":"start"});
      key.current=undefined;
      setTimer(result.stopped_at?null:result);
      if(result.recovery)setNotice("Time was stopped. Review the labor recovery entry before posting a cost.");
      await reload();
    }catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  const costs=records.filter(row=>workCostMatches(record,row)&&row.status==="posted");
  const total=costs.reduce((sum,row)=>sum+row.amount_cents,0);
  const approved=numberValue(record.data.approved_amount_cents);
  return <section className="panel-gap pad-divider"><h3>Labor timer</h3>
    {error?<Failure>{error}</Failure>:null}
    {notice?<p className="notice" role="status">{notice}</p>:null}
    {timer?<p>Started {displayDate(timer.started_at,zone)}.</p>:null}
    {(timer||!["cancelled","completed","closed"].includes(record.status))?
      <button type="button" className="button subtle" disabled={busy||timer===undefined} onClick={()=>void change()}>
        {timer?"Stop and log time":"Start labor timer"}
      </button>:null}
    {showCosts?<><p>{costs.length} posted cost entries · <strong>{Money(total)}</strong>{
      approved?" · "+Money(approved)+" approved":""}{approved&&total>approved?" · Over approved cost":""}</p>
      <a className="button subtle small" href={"/api/maintenance/bill-back?id="+record.id}>Download work order costs</a></>:null}
  </section>;
}
