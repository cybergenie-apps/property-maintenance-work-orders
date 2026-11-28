"use client";
import { useState } from "react";
import type { AppRecord } from "@/lib/model";
import { displayDate,Failure,messageOf,requestJson } from "./ui";

export function MaintenanceRulePreview({rule,records,zone}:{rule:AppRecord;records:AppRecord[];zone:string}) {
  const [result,setResult]=useState<{candidates:{ticket_id:string}[];history:{ticket_id:string;created_at:string}[]}>();
  const [error,setError]=useState("");
  function found(id:string) {return records.find(row=>row.id===id)?.title||"Work order";}
  return <section className="panel-gap pad-divider"><h3>Escalation preview and history</h3>
    {error?<Failure>{error}</Failure>:null}
    <button type="button" className="button subtle" onClick={async()=>{
      setError("");try{setResult(await requestJson("maintenance/rule?id="+rule.id));}catch(error){setError(messageOf(error));}
    }}>Preview saved rule</button>
    {result?<div className="form-grid panel-gap">
      <div><h4>Currently eligible</h4>{result.candidates.length?<ul>{result.candidates.map(row=><li key={row.ticket_id}>{found(row.ticket_id)}</li>)}</ul>:<p>No matching work orders.</p>}</div>
      <div><h4>Past escalations</h4>{result.history.length?<ul>{result.history.map(row=><li key={row.ticket_id}>
        {found(row.ticket_id)} · {displayDate(row.created_at,zone)}</li>)}</ul>:<p>No escalations recorded.</p>}</div>
    </div>:null}
  </section>;
}
