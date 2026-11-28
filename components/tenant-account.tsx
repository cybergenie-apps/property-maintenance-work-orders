"use client";

import { useState } from "react";
import type { AppRecord } from "@/lib/model";
import type { TenantAccountHistory } from "@/lib/tenant-account";
import { displayDate,Failure,Money,messageOf,requestJson,Status } from "./ui";

export function TenantAccount({record,zone,onOpen}:{record:AppRecord;zone:string;onOpen:(row:AppRecord)=>void}) {
  const [account,setAccount]=useState<TenantAccountHistory>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function load() {
    setBusy(true);setError("");
    try {setAccount(await requestJson<TenantAccountHistory>("maintenance/account?id="+record.id));}
    catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  async function open(id:string) {
    setError("");
    try {onOpen(await requestJson<AppRecord>("maintenance/record-link?id="+id));}
    catch(error){setError(messageOf(error));}
  }
  return <section className="panel-gap pad-divider">
    <div className="panel-heading"><div><h3>Account history</h3><p>Tenancy dates, contacts and maintenance charges.</p></div>
      <button type="button" className="button subtle" disabled={busy} onClick={()=>void load()}>{account?"Refresh account history":"View account history"}</button>
    </div>
    {error?<Failure>{error}</Failure>:null}
    {account?<>
      {account.limited?<p className="notice">Showing the latest 250 tenancies and work records.</p>:null}
      {account.tenants.map(tenant=><section key={tenant.id} className="panel-gap">
        <h4>{tenant.name}</h4>
        <dl className="read-grid">
          <div><dt>Emergency contact</dt><dd>{[tenant.emergency,tenant.phone].filter(Boolean).join(" · ")||"Unavailable"}</dd></div>
          <div><dt>Insurance expires</dt><dd>{tenant.insurance||"Unavailable"}</dd></div>
          {tenant.account?<div><dt>Accounting reference</dt><dd>{tenant.account}</dd></div>:null}
        </dl>
      </section>)}
      <h4>Tenancy and balances</h4>
      <div className="feed-list">
        {account.occupancy.map(row=><section className="feed-item" key={row.id}>
          <div><button type="button" className="button subtle small" onClick={()=>void open(row.id)}>
            {row.tenant || row.suite} · {row.tenant?row.suite:row.property}
          </button>
            <small>{row.moveIn} – {row.moveOut||"Current"} · {row.property}</small>
            <small>{[row.lease&&"Lease "+row.lease,row.invoice&&"External invoice "+row.invoice].filter(Boolean).join(" · ")}</small>
            {row.balance!==null?<small>Reported balance {Money(row.balance)}{row.balanceDate?" as of "+row.balanceDate:""}</small>:null}
            {row.terms?<small>{row.terms}</small>:null}
          </div><Status value={row.status}/>
        </section>)}
        {!account.occupancy.length?<p className="muted">No recorded tenancies.</p>:null}
      </div>
      <h4 className="panel-gap">Requests and work orders</h4>
      <div className="feed-list">
        {account.work.map(row=><button className="feed-item" type="button" key={row.id} onClick={()=>void open(row.id)}>
          <span><strong>{row.title}</strong><small>{[row.tenant,row.property,displayDate(row.date,zone,false)].filter(Boolean).join(" · ")}</small>
            {row.billback!==null?<small>Posted bill-back {Money(row.billback)} · Approved {Money(row.approved)}</small>:null}</span>
          <Status value={row.status}/>
        </button>)}
        {!account.work.length?<p className="muted">No linked maintenance requests or work orders.</p>:null}
      </div>
    </>:null}
  </section>;
}
