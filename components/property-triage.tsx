"use client";

import { useState } from "react";
import type { AppRecord } from "@/lib/model";
import { stringValue } from "@/lib/model";
import { propertyTriage, triageQueues, type TriageQueue } from "@/lib/triage";
import { displayDate, Failure, Glyph, messageOf, Status } from "./ui";

export function PropertyTriage({records, zone, onOpen, refresh}: {
  records:AppRecord[]; zone:string; onOpen:(record:AppRecord)=>void; refresh:()=>Promise<unknown>;
}) {
  const [clock,setClock] = useState(Date.now);
  const [selected,setSelected] = useState<{property:string;queue:TriageQueue}>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const properties = propertyTriage(records,clock);
  const active = properties.find(row => row.id === selected?.property);
  const items = active && selected ? active.items[selected.queue] : [];
  const queue = triageQueues.find(row => row.key === selected?.queue);
  async function reload() {
    setBusy(true);setError("");
    try { await refresh();setClock(Date.now()); }
    catch (error) { setError(messageOf(error)); }
    finally { setBusy(false); }
  }

  return <>
    <div className="view-heading">
      <div><h1>Property triage</h1><p>See which properties need attention, then open the work that needs a decision.</p></div>
      <button type="button" className="button subtle" onClick={reload} disabled={busy}>
        <Glyph name="repeat" size={17}/>{busy ? "Refreshing…" : "Refresh"}
      </button>
    </div>
    {error ? <Failure>{error}</Failure> : null}
    {properties.length ? <div className="triage-grid">
      {properties.map(property => <section className="panel feed-panel" key={property.id}>
        <div className="panel-heading"><div><h2>{property.title}</h2><p>Open a queue to review its work.</p></div></div>
        <div className="triage-queues">
          {triageQueues.map(({key,label}) => <button key={key} type="button"
            aria-pressed={selected?.property === property.id && selected.queue === key}
            className="button subtle" onClick={() => setSelected({property:property.id,queue:key})}>
            <span>{label}</span><strong>{property.items[key].length}</strong>
          </button>)}
        </div>
      </section>)}
    </div> : <div className="panel"><p className="empty-inline">Create a property to start tracking work.</p></div>}
    {active && queue ? <section className="panel feed-panel">
      <div className="panel-heading"><div><h2>{queue.label}</h2><p>{active.title}</p></div></div>
      {items.length ? <div className="feed-list">{items.map(row => <button type="button" key={row.id}
        className="feed-item" onClick={() => onOpen(row)}>
        <span className="feature-icon"><Glyph name="tools" size={17}/></span>
        <span><strong>{row.title}</strong><small>{displayDate(
          stringValue(row.data.resolution_due_at) || row.starts_at || row.updated_at,
          stringValue(row.data.timezone) || zone,
        )}</small></span>
        <Status value={row.status}/>
      </button>)}</div> : <p className="empty-inline">There is no work in this queue.</p>}
    </section> : null}
  </>;
}
