"use client";
import type { PropertyField } from "@/lib/property-forms";

export function PropertyQuestions({questions,answers,update,requireAll}:{
  questions:PropertyField[];answers:Record<string,string>;update:(key:string,value:string)=>void;requireAll:boolean;
}) {
  return <div className="form-grid">
    {questions.map(field=><label className="field" key={field.key}><span>{field.label}</span>
      {field.type==="yes/no"?<select value={answers[field.key]??""} required={requireAll&&field.required}
        onChange={event=>update(field.key,event.target.value)}>
        <option value="">Choose…</option><option>Yes</option><option>No</option>
      </select>:<input value={answers[field.key]??""} required={requireAll&&field.required} maxLength={300}
        inputMode={field.type==="number"?"decimal":undefined} onChange={event=>update(field.key,event.target.value)}/>}
    </label>)}
  </div>;
}
