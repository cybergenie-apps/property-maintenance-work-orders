"use client";
import { useState,type FormEvent } from "react";
import type { PortalView } from "@/lib/model";
import { Failure,messageOf,requestJson } from "./ui";

export function MaintenancePreferences({token,record,reload}:{
  token:string;record:PortalView;reload:()=>Promise<void>;
}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  async function submit(data:Record<string,unknown>) {
    setBusy(true);setError("");setNotice("");
    try{const result=await requestJson<{message:string}>("maintenance/preferences",{token,...data});await reload();setNotice(result.message);}
    catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  function feedback(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();const form=new FormData(event.currentTarget);
    void submit({rating:Number(form.get("rating")),feedback:form.get("feedback")});
  }
  return <section className="panel pad feed-panel panel-gap"><h2>Visit preferences</h2>
    {error?<Failure>{error}</Failure>:null}{notice?<p role="status" className="notice">{notice}</p>:null}
    {!record.feedbackEligible?<label className="toggle-line">
      <input type="checkbox" checked={record.optionalReminders===true} disabled={busy}
        onChange={event=>void submit({enabled:event.target.checked})}/><span>Email me optional preventive visit reminders</span>
    </label>:null}
    {record.feedbackEligible?<form className="form-grid" onSubmit={feedback}>
      <label className="field"><span>Rate the completed service</span><select name="rating" defaultValue={record.feedbackRating??""} required>
        <option value="">Choose a rating</option>{[5,4,3,2,1].map(option=><option key={option} value={option}>{option} / 5</option>)}</select></label>
      <label className="field"><span>Comments (optional)</span><textarea name="feedback" maxLength={800}/></label>
      <button className="button primary" disabled={busy}>Save service feedback</button>
    </form>:null}
  </section>;
}
