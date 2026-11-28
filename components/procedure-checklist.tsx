"use client";
import type { FileRow,Profile } from "@/lib/model";
import { procedureEntries,type ProcedureStep } from "@/lib/procedure";
import { Failure,messageOf,sendFile } from "./ui";
import { useState } from "react";

export function ProcedureChecklist({steps,value,owners,ownerOptions,person,record,revision,files,onResults,onOwners,onUploaded}:{
  steps:ProcedureStep[];value:unknown;owners:unknown;ownerOptions:Profile[];person:Profile;record?:string;revision?:string;files:FileRow[];
  onResults:(value:string)=>void;onOwners:(value:string)=>void;onUploaded:()=>Promise<void>;
}) {
  const [error,setError]=useState("");
  const answers=procedureEntries(value);
  const assigned=procedureEntries(owners);
  function edit(entries:string[],index:number,value:string,change:(next:string)=>void) {
    const incoming=steps.map((_,i)=>i===index?value:entries[i]??"");
    change(JSON.stringify(incoming));
  }
  return <section className="pad-divider panel-gap"><h3>Procedure checklist</h3>
    {error?<Failure>{error}</Failure>:null}
    {steps.map((step,index)=>{
      const closed=person.role==="vendor" && !!assigned[index] && assigned[index]!==person.id;
      const photo=files.find(file=>file.procedure_step===revision+":"+index);
      const label=step.title+(step.required?" (required)":"");
      return <div className="form-grid pad-divider panel-gap" key={index}>
        <div className="field">
          {step.type==="checkbox"?<label className="toggle-line"><input type="checkbox" checked={answers[index]==="Done"} disabled={closed}
            onChange={event=>edit(answers,index,event.target.checked?"Done":"",onResults)}/><span>{label}</span></label>:
          step.type==="photo"?<label className="field"><span>{label}</span>
            {photo?<a href={"/api/file?id="+photo.id}>{photo.filename}</a>:null}
            {record&&revision?<input type="file" accept="image/png,image/jpeg,image/webp" disabled={closed} onChange={event=>{
              const file=event.target.files?.[0];if(!file)return;
              setError("");void sendFile(file,{id:record,step:index}).then(onUploaded).catch(error=>setError(messageOf(error)));
            }}/>:<small>Save the work order to attach evidence.</small>}</label>:
          step.type==="yes/no"?<label className="field"><span>{label}</span>
            <select value={answers[index]??""} disabled={closed} onChange={event=>edit(answers,index,event.target.value,onResults)}>
              <option value="">Choose…</option><option>Yes</option><option>No</option></select></label>:
          <label className="field"><span>{label}</span><input maxLength={300} disabled={closed} inputMode={step.type==="reading"?"decimal":undefined}
            value={answers[index]??""} onChange={event=>edit(answers,index,event.target.value,onResults)}/></label>}
        </div>
        {person.role!=="vendor"?<label className="field"><span>Step owner</span><select value={assigned[index]??""}
          onChange={event=>edit(assigned,index,event.target.value,onOwners)}>
          <option value="">Any assigned person</option>{ownerOptions.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>:closed?<small>Assigned to another team member</small>:null}
      </div>;
    })}
  </section>;
}
