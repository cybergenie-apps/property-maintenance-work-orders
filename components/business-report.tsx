"use client";

import { useState,type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import type { MaintenanceReport } from "@/lib/business-report";
import { csvCell } from "@/lib/csv";
import { Failure,Money,messageOf,requestJson,Status } from "./ui";

type Metric=MaintenanceReport["metrics"][number]["key"];

export function BusinessReport({records,zone,onOpen}:{records:AppRecord[];zone:string;onOpen:(row:AppRecord)=>void}) {
  const [today]=useState(()=>new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"}).format(new Date()));
  const [report,setReport]=useState<MaintenanceReport>();
  const [metric,setMetric]=useState<Metric>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const byId=new Map(records.map(row=>[row.id,row]));
  const displayed=report?.rows.filter(row=>!metric||row.values[metric]!==undefined)??[];
  async function run(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setError("");setBusy(true);
    try {
      const params=new URLSearchParams(Array.from(new FormData(event.currentTarget),([key,value])=>[key,String(value)]));
      setReport(await requestJson<MaintenanceReport>("business-report?"+params));
      setMetric(undefined);
    }catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  async function open(id:string) {
    setError("");
    try {onOpen(byId.get(id)??await requestJson<AppRecord>("maintenance/record-link?id="+id));}
    catch(error){setError(messageOf(error));}
  }
  function download() {
    if(!report)return;
    const columns=report.metrics.filter(item=>!metric||item.key===metric);
    const header=["Title","Property","Priority","Date","Status",...columns.map(item=>item.label+(item.money?" (cents)":""))];
    const rows=displayed.map(row=>[row.title,byId.get(row.location)?.title??row.location,row.group,row.date,row.status,
      ...columns.map(item=>row.values[item.key]??"")]);
    const csv=[header,...rows].map(row=>row.map(csvCell).join(",")).join("\r\n");
    const name=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a");link.href=name;link.download="business-report.csv";link.click();
    setTimeout(()=>URL.revokeObjectURL(name),1000);
  }
  return <>
    <div className="view-heading"><div><h1>Maintenance reports</h1><p>Backlog, resolution targets, visits and posted costs by property.</p></div></div>
    <section className="panel feed-panel">
      <form onSubmit={run} className="form-grid">
        <label className="field"><span>From</span><input name="from" type="date" required defaultValue={today}/></label>
        <label className="field"><span>Through</span><input name="through" type="date" required defaultValue={today}/></label>
        <label className="field"><span>Location</span><select name="location"><option value="">All assigned locations</option>
          {records.filter(row=>row.kind==="location").map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
        <label className="field"><span>Priority</span><select name="detail" defaultValue="">
          <option value="">Any priority</option>{["Routine","Urgent","Emergency"].map(value=><option key={value}>{value}</option>)}
        </select></label>
        <div className="actions"><button className="button primary" disabled={busy}>Run report</button>
          {report?<button type="button" className="button subtle" onClick={download}>Download CSV</button>:null}</div>
      </form>
      {error?<Failure>{error}</Failure>:null}
      {report?<>
        <p className="muted panel-gap">Backlog includes earlier requests still open. Other totals use the selected dates in {report.zone.replaceAll("_"," ")}.</p>
        <dl className="read-grid panel-gap">{report.metrics.map(item=><div key={item.key}>
          <dt><button type="button" className="button subtle small" aria-pressed={metric===item.key}
            onClick={()=>setMetric(metric===item.key?undefined:item.key)}>{item.label}</button></dt>
          <dd>{item.money?Money(item.value):item.value.toLocaleString(undefined,{maximumFractionDigits:2})}</dd>
        </div>)}</dl>
        <details className="panel-gap"><summary>Daily completion and cost trends</summary>
          <div className="table-scroll panel-gap"><table>
            <thead><tr><th scope="col">Date</th><th scope="col">Opened</th><th scope="col">Completed</th>
              <th scope="col">Labor minutes</th><th scope="col">Posted cost</th></tr></thead>
            <tbody>{report.trend.map(day=><tr key={day.date}><th scope="row">{day.date}</th><td>{day.opened}</td>
              <td>{day.completed}</td><td>{day.labor.toLocaleString(undefined,{maximumFractionDigits:2})}</td><td>{Money(day.cost)}</td></tr>)}</tbody>
          </table></div>
        </details>
        <h3 className="panel-gap">{report.metrics.find(item=>item.key===metric)?.label||"Report records"}</h3>
        <div className="feed-list">
          {displayed.map(row=><button key={row.id} className="feed-item" type="button" onClick={()=>void open(row.id)}>
            <span><strong>{row.title}</strong><small>{row.date} · {row.group}{byId.has(row.location)?" · "+byId.get(row.location)?.title:""}</small></span>
            {row.values.cost!==undefined?<span>{Money(row.values.cost)}</span>:null}<Status value={row.status}/>
          </button>)}
        </div>
        {!displayed.length?<p className="muted">No matching records.</p>:null}
      </>:null}
    </section>
  </>;
}
