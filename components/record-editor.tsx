"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ProcedureChecklist } from "./procedure-checklist";
import { maintenanceWorkTypes } from "@/lib/work-types";
import { procedureSteps } from "@/lib/procedure";
import { MaintenanceRulePreview } from "./maintenance-rule-preview";
import { maintenanceLabels } from "@/lib/status-labels";
import { TenantAccount } from "./tenant-account";
import { MaintenanceClock } from "./maintenance-clock";
import { PropertyQuestions } from "./property-questions";
import { answersOf,savedPropertyForm } from "@/lib/property-forms";
import type { AppRecord, Charge, Conversion, Entity, EventRow, FileRow, MessageRow, PaymentPurpose, PortalView, Profile, RecordDraft } from "@/lib/model";
import { allowedStates, isOperator, labelFor, numberValue, stringValue } from "@/lib/model";
import { allowedPayments } from "@/lib/payment-rules";
import { centsInput, fieldToDraft } from "@/lib/validation";
import {
  type Choice, defaultValue, displayDate, displayDetail, Failure, FieldInput, Glyph, lineItems, messageOf, Money, requestJson, sendFile, Status,
} from "./ui";

type Props = {
  entity:Entity;record?:AppRecord;initial?:RecordDraft;records:AppRecord[];people:Profile[];profile:Profile;zone:string;mode:string;
  onClose:()=>void;onSave:(row:AppRecord)=>Promise<void>;onConvert:(row:AppRecord,action:Conversion)=>void;
  onOpen:(row:AppRecord)=>void;reload:()=>Promise<unknown>;
};
type Details = {feedback?:{rating:number|null}|null;files:FileRow[];events:EventRow[];messages:MessageRow[];payments:Charge[];creditsUsed?:number;view?:PortalView;requestTenants?:Choice[]|null;inheritsRequestAccount?:boolean;inheritedCustomer?:string|null};
type Checkout = {payment:string;amount:number;mode:"demo" | "stripe";url:string|null};

function beginning(entity:Entity,record?:AppRecord,initial?:RecordDraft) {
  const fields = Object.fromEntries(entity.fields.map((field) => [field.key,record?.data[field.key] !== undefined
    ? fieldToDraft(field,record.data[field.key]) : defaultValue(field)]));
  return {...fields,...(record?.kind === "request" ? {customer:record.customer_id,location:record.location_id} : {}),...initial?.data};
}

export function RecordEditor({entity,record,initial,records,people,profile,zone,mode,onClose,onSave,onConvert,onOpen,reload}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab,setTab] = useState("details");
  const [title,setTitle] = useState(record?.title ?? initial?.title ?? "");
  const [status,setStatus] = useState(record?.status ?? initial?.status ?? entity.states[0]);
  const [data,setData] = useState<Record<string,unknown>>(() => beginning(entity,record,initial));
  const [detail,setDetail] = useState<Details|null>(null);
  const [origin,setOrigin] = useState<{id:string;publicRequest:boolean}|null>(null);
  const [loading,setLoading] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [answers,setAnswers]=useState(()=>answersOf(record?.data.completion_answers));
  const [notice,setNotice] = useState("");
  const [acknowledged,setAcknowledged] = useState(false);
  const [share,setShare] = useState("");
  const [checkout,setCheckout] = useState<Checkout|null>(null);
  const [refund,setRefund] = useState("");
  const [priceItem,setPriceItem] = useState("");
  const [billingAction,setBillingAction] = useState<"pause"|"resume"|"cancel"|null>(null);
  const [refundAmount,setRefundAmount] = useState("");
  const operator = isOperator(profile);
  const selectedProperty=records.find(row=>row.kind==="location"&&row.id===(data.location||record?.location_id));
  const workTypes=[...new Set([...maintenanceWorkTypes(selectedProperty?.data.work_types),stringValue(data.work_type)].filter(Boolean))];
  const managesPolicy=profile.role==="owner"||profile.role==="manager";
  const closeoutRequired=record?.data.closeout_required===true||
    records.some(row=>row.kind==="location"&&row.id===record?.location_id&&row.data.require_closeout_signoff===true);
  const editable = operator || profile.role === "vendor" && record?.kind === "ticket";
  const refZone = records.find(({id}) => id === data.location)?.data.timezone ?? record?.data.timezone;
  const timeZone = stringValue(refZone) || zone;
  const id = record?.id;
  const requestScopeChanged = stringValue(data.unit)!==stringValue(record?.data.unit) ||
    stringValue(data.location)!==stringValue(record?.location_id);
  const requestTenants = detail?.requestTenants ?? (record?.kind==="request" && !detail ? [] : undefined);
  const tenantChoices = requestTenants && (requestScopeChanged ? [] : requestTenants);
  const legacyRequestLink = !!detail?.requestTenants && !!record?.customer_id &&
    record.data.request_verified_customer!==record.customer_id;
  const hasRequesterEmail = record?.kind==="request" && !!record.data.requester_email;
  const linkedOrigin = record?.kind==="ticket" && !!record.parent_id;
  const verifiedOrigin = linkedOrigin && detail?.inheritsRequestAccount===true;
  const fixedOrigin = linkedOrigin && (!detail || verifiedOrigin);
  const selectedOrigin = entity.key==="ticket" && !fixedOrigin ? stringValue(data.request) : "";
  const draftOrigin = selectedOrigin!==record?.parent_id ? selectedOrigin : "";
  const draftOriginStatus = origin?.id===draftOrigin ? origin.publicRequest : null;
  const inheritedCustomerField = fixedOrigin || !!draftOrigin && draftOriginStatus!==false;
  const resolvedInheritance = verifiedOrigin || draftOriginStatus===true;
  let tenantHint = "Confirm the tenant before linking their account.";
  if (requestScopeChanged) tenantHint = "Save the location and suite before selecting a tenant.";
  else if (legacyRequestLink) {
    tenantHint = "To verify the existing link, clear the customer and save. Then select the confirmed tenant.";
  }

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => {if(el?.open)el.close();};
  },[]);
  useEffect(() => {
    let current = true;
    if (id) {
      requestJson<Details>("record?id="+id).then((next) => {if(current)setDetail(next);})
        .catch((error) => {if(current)setError(messageOf(error));});
    }
    return () => {current = false;};
  },[id,record?.version]);
  useEffect(() => {
    if (!draftOrigin || !operator) return;
    let current = true;
    requestJson<Details>("record?id="+draftOrigin)
      .then(result=>{if(current)setOrigin({id:draftOrigin,publicRequest:Array.isArray(result.requestTenants)});})
      .catch(error=>{if(current)setError(messageOf(error));});
    return ()=>{current=false;};
  },[draftOrigin,operator]);
  async function run<T>(work:()=>Promise<T>) {
    setBusy(true);setError("");setNotice("");
    try {return await work();}
    catch(error){setError(messageOf(error));return null;}
    finally {setBusy(false);}
  }
  async function updateDetails() {
    if (id) setDetail(await requestJson<Details>("record?id="+id));
  }
  const completion=savedPropertyForm(record?.data.completion_schema);
  const requester=savedPropertyForm(record?.data.request_schema);
  async function save(event:FormEvent) {
    event.preventDefault();
    const allowed = operator ? data : Object.fromEntries(Object.entries(data)
      .filter(([key])=>["starts_at","ends_at","resolution","procedure_results"].includes(key)));
    const item = await run(() => requestJson<AppRecord>("record",{id,kind:entity.key,title,status,version:record?.version,
      data:{...allowed,...(operator && resolvedInheritance ? {customer:""} : {}),
        ...(operator && verifiedOrigin ? {request:record?.parent_id} : {}),
        ...(completion.length?{completion_answers:answers}:{})}}));
    if (!item) return;
    setStatus(item.status);setTitle(item.title);setData(beginning(entity,item));setNotice("Saved.");
    await onSave(item);
  }
  async function start(purpose:PaymentPurpose) {
    const result = await run(() => requestJson<Checkout>("payments/start",{id,purpose}));
    if (result?.url) window.location.assign(result.url);
    else if(result)setCheckout(result);
  }
  async function complete() {
    if(!checkout) return;
    await run(async () => {
      const result = await requestJson<{result:string}>("payments/demo",{id,payment:checkout.payment});
      setCheckout(null);
      await updateDetails();
      const next = await requestJson<{records:AppRecord[]}>("workspace");
      const updated = next.records.find((row)=>row.id===id);
      if(updated){setStatus(updated.status);setData(beginning(entity,updated));await onSave(updated);}
      setNotice(["paid","duplicate","already_processed"].includes(result.result) ? "Test payment recorded." : "Test payment requires review.");
    });
  }
  async function makeShare() {
    const response = await run(() => requestJson<{url:string}>("share",{id}));
    if (response) setShare(response.url);
  }
  async function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const due = stringValue(form.get("due"));
    await run(async () => {
      await requestJson("message",{id,channel:form.get("channel"),subject:form.get("subject"),body:form.get("body"),
        due:due ? new Date(due).toISOString() : undefined,link:form.get("link")==="on"});
      await updateDetails();setNotice("Message queued.");
    });
  }
  async function upload(file:File) {
    await run(async () => {await sendFile(file,{id});await updateDetails();setNotice("Attachment added.");});
  }
  async function requestRefund(event:FormEvent) {
    event.preventDefault();
    await run(async () => {
      const amount = refundAmount ? Math.round(Number(refundAmount)*100) : undefined;
      const result = await requestJson<{status:string}>("payments/refund",{id,payment:refund,amount});
      setRefund("");setRefundAmount("");await updateDetails();await reload();
      setNotice(result.status === "requested" ? "Refund requested. The provider event will update the balance." : "Refund recorded.");
    });
  }
  async function manageBilling() {
    if (!billingAction) return;
    await run(async () => {
      const result = await requestJson<{status:string}>("payments/subscription",{id,command:billingAction});
      setBillingAction(null); await updateDetails();
      const next = await requestJson<{records:AppRecord[]}>("workspace");
      const latest=next.records.find((row)=>row.id===id);
      if(latest){setStatus(latest.status);setData(beginning(entity,latest));await onSave(latest);}
      setNotice("Subscription "+result.status+".");
    });
  }
  const priced = records.filter((row)=>row.kind==="price_item"&&row.status==="active");
  const subscribed = detail?.payments.some((item)=>item.period && item.provider_subscription && item.status==="paid");
  const labels=maintenanceLabels(records,entity.key,stringValue(data.location)||record?.location_id||null);
  const choices = record && profile.role !== "vendor" ? allowedStates(entity,record.status)
    : record && profile.role === "vendor" ? allowedStates(entity,record.status).filter((item)=>[record.status,"scheduled","in_progress","completed"].includes(item))
    : entity.states;
  const related = id ? records.filter((row)=>row.parent_id===id || row.data.asset===id || row.data.plan===id ||
    row.data.preventive===id || row.data.unit===id || record?.kind==="customer"&&row.customer_id===id).slice(0,25) : [];
  const tabs = ["details",...(id ? ["activity"] : []),...(id && operator && entity.section==="operations" ? ["customer"] : [])];

  return <dialog className="record-dialog" ref={dialog} aria-labelledby="record-heading" onCancel={(event)=>{event.preventDefault();onClose();}}>
    <div className="drawer-header">
      <div><p className="eyebrow">{entity.label}</p><h2 id="record-heading">{record?.title ?? "New "+entity.label.toLowerCase()}</h2></div>
      {record ? <Status value={record.status} label={labels.get(record.status)?.label} style={labels.get(record.status)?.color}/>:null}
      <button className="button icon subtle" type="button" aria-label="Close record" onClick={onClose}><Glyph name="close"/></button>
    </div>
    <div className="drawer-tabs tab-list">
      {tabs.map((option)=><button key={option} type="button" aria-pressed={tab===option} className={tab===option?"selected":""}
        onClick={()=>{setTab(option);setError("");}}>{option==="customer"?"Customer tools":labelFor(option)}</button>)}
    </div>
    <div className="drawer-content">
      {error ? <Failure>{error}</Failure>:null}
      {notice ? <p className="notice" role="status">{notice}</p>:null}
      {tab==="details" ? <>
        {operator && record?.kind==="ticket" && record.data.resolution_due_at ? <p className="notice">
          Resolution target: {record.data.due_on
            ? displayDate(stringValue(record.data.due_on),"UTC",false) + " · End of local day"
            : displayDate(stringValue(record.data.resolution_due_at),timeZone)}
        </p> : null}
        {editable ? <form id="record-form" onSubmit={save}>
          {record?.kind==="routing_rule" && operator?<MaintenanceRulePreview rule={record} records={records} zone={zone}/>:null}
          <div className="form-grid">
            <label className="field"><span>Name</span><input required value={title} maxLength={180} readOnly={!operator}
              onChange={(event)=>setTitle(event.target.value)}/></label>
            <label className="field"><span>Status</span><select aria-label="Status" value={status} onChange={(event)=>setStatus(event.target.value)}>
              {choices.filter(item=>item!=="closed"||record?.status==="closed"||entity.key!=="ticket"||!closeoutRequired)
                .sort((a,b)=>(labels.get(a)?.order??100)-(labels.get(b)?.order??100))
                .map(item=><option value={item} key={item}>{labels.get(item)?.label||labelFor(item)}</option>)}</select></label>
            {entity.fields.filter((field)=>!["procedure_results","procedure_owners"].includes(field.key) &&
              (!["require_closeout_signoff","work_types"].includes(field.key)||managesPolicy) &&
              (field.key!=="work_type"||workTypes.length>0) && (operator || ["starts_at","ends_at","resolution"].includes(field.key))).map((field)=>{
              const customerField = field.key==="customer";
              if (customerField && inheritedCustomerField || field.key==="request" && fixedOrigin) {
                const ref = customerField ? detail?.inheritedCustomer : record?.parent_id;
                const checking = customerField && (fixedOrigin ? !detail : draftOriginStatus===null);
                const name = checking ? "Checking the originating request" :
                  customerField && (!fixedOrigin || requestScopeChanged) ? "From the originating request" :
                  records.find(row=>row.id===ref)?.title ?? (ref ? "Linked record" : "No verified tenant");
                const hint = customerField && !checking;
                return <label key={field.key} className="field">
                  <span>{field.label}</span>
                  <input aria-label={field.label} aria-describedby={hint ? "work-order-account-hint" : undefined}
                    value={name} readOnly/>
                  {hint ? <small id="work-order-account-hint">Change the customer on the originating maintenance request.</small> : null}
                </label>;
              }
              return <FieldInput key={field.key}
              field={field.key==="work_type"?{...field,type:"select",choices:workTypes}:
                field.key==="customer" && detail?.requestTenants ? {...field,hint:tenantHint} : field}
              timezone={timeZone} value={data[field.key]} records={records} people={people}
              choices={field.key==="customer" ? tenantChoices : undefined}
              change={(value)=>setData((before)=>({...before,[field.key]:value,
                ...(field.key==="location"?{work_type:""}:{}),
                ...(detail?.requestTenants && ["location","unit"].includes(field.key) && value!==before[field.key]
                  ? {customer:""} : {})}))}/>;
            })}
            {operator && priced.length && entity.fields.some((field)=>field.key==="line_items") ? <div className="field wide">
              <label htmlFor="price-book-select">Use the price book</label>
              <div className="actions"><select id="price-book-select" value={priceItem} onChange={(event)=>setPriceItem(event.target.value)}>
                <option value="">Choose a price item</option>{priced.map((row)=><option value={row.id} key={row.id}>
                  {row.title} · {Money(row.amount_cents)}</option>)}</select>
                <button type="button" className="button subtle" disabled={!priceItem}
                  onClick={()=>{const item=priced.find((row)=>row.id===priceItem);if(!item)return;
                    setData((previous)=>({...previous,line_items:[...(Array.isArray(previous.line_items)?previous.line_items:[]),
                      {description:item.title,quantity:1,price:centsInput(item.amount_cents)}]}));setPriceItem("");}}>
                  Add from price book</button></div></div>:null}
          </div>
          {record?.kind==="ticket" && record.data.procedure_snapshot?<ProcedureChecklist
            steps={procedureSteps(record.data.procedure_snapshot)} value={data.procedure_results} owners={data.procedure_owners}
            ownerOptions={people.filter(person=>person.id===record.assignee_id ||
              Array.isArray(record.data.helper_ids)&&record.data.helper_ids.some(id=>id===person.id))}
            person={profile} record={record.id} revision={stringValue(record.data.procedure_revision)} files={detail?.files??[]}
            onResults={value=>setData(old=>({...old,procedure_results:value}))}
            onOwners={value=>setData(old=>({...old,procedure_owners:value}))} onUploaded={updateDetails}/>:null}
          {completion.length?<section className="panel-gap"><h3>Property completion checklist</h3>
            <PropertyQuestions questions={completion} answers={answers} requireAll={["completed","closed"].includes(status)}
              update={(key,value)=>setAnswers(old=>({...old,[key]:value}))}/>
          </section>:null}
          {entity.fields.some((field)=>field.type==="datetime") ? <p className="muted">Times in {timeZone.replaceAll("_"," ")}.</p>:null}
        </form>: null}
        {operator&&record?.kind==="ticket"&&record.status==="completed"?<section className="panel-gap pad-divider">
          <h3>Closeout sign-off</h3>
          <p className="muted">{closeoutRequired?"A staff sign-off is required at this property. ":""}Approve the completion evidence saved on this work order.</p>
          <label className="toggle-line"><input type="checkbox" checked={acknowledged} onChange={event=>setAcknowledged(event.target.checked)}/>
            <span>I reviewed the saved work and approve closing it.</span></label>
          <button type="button" className="button subtle" disabled={!acknowledged||busy} onClick={async()=>{
            const saved=await run(()=>requestJson<AppRecord>("maintenance/closeout",{id:record.id,version:record.version,acknowledged}));
            if(saved){setStatus(saved.status);setData(beginning(entity,saved));setNotice("Work order signed and closed.");await onSave(saved);}
          }}>Sign off and close</button>
        </section>:null}
        {operator&&record?.kind==="ticket"&&record.data.closeout_signed_at?<section className="notice">
          <strong>Signed off by {stringValue(record.data.closeout_signed_name)}</strong>
          <p>{displayDate(stringValue(record.data.closeout_signed_at),timeZone)} · Work order revision {numberValue(record.data.closeout_signed_version)}</p>
        </section>:null}
        {!operator && record ? <dl className="read-grid">
          {entity.fields.filter((field)=>record.data[field.key] != null && field.type!=="lines").map((field)=><div key={field.key}>
            <dt>{field.label}</dt><dd>{displayDetail(field,detail?.view?.data[field.key] ?? record.data[field.key],timeZone)}</dd>
          </div>)}</dl>:null}
        {record?.kind==="pass" && detail?.creditsUsed!==undefined ?
          <p className="notice">{detail.creditsUsed} class credits used{record.data.unlimited ? " · Unlimited pass" :
            " · "+Math.max(0,numberValue(record.data.credits)-detail.creditsUsed)+" remaining"}.</p>:null}
        {operator && record?.kind==="request" && record.data.requester_email ? <section className="pad-divider panel-gap">
          <h3>Submitted contact</h3>
          <dl className="read-grid">
            <div><dt>Name</dt><dd>{stringValue(record.data.requester_name)}</dd></div>
            <div><dt>Email</dt><dd>{stringValue(record.data.requester_email)}</dd></div>
            {record.data.requester_phone ? <div><dt>Phone</dt><dd>{stringValue(record.data.requester_phone)}</dd></div> : null}
          </dl>
        </section> : null}
        {requester.length?<section className="pad-divider panel-gap"><h3>Answers from requester</h3>
          <dl className="read-grid">{requester.map(field=><div key={field.key}>
            <dt>{field.label}</dt><dd>{answersOf(record?.data.request_answers)[field.key]||"—"}</dd></div>)}</dl>
        </section>:null}
        {operator && record && ["customer","unit"].includes(record.kind)
          ? <TenantAccount record={record} zone={timeZone} onOpen={onOpen}/> : null}
        {record?.kind==="ticket" && (operator||profile.role==="vendor")?
          <MaintenanceClock record={record} records={records} zone={timeZone} showCosts={operator} reload={reload}/>:null}
        {record && entity.document && operator ? <Link className="button subtle" href={"/workspace/print?id="+id} target="_blank">
          <Glyph name="document" size={16}/> Open {entity.document.toLowerCase()}</Link>:null}
        {record && operator && entity.conversion?.some((item)=>item.when.includes(record.status)) ?
          <div className="actions panel-gap">{entity.conversion.filter((item)=>item.when.includes(record.status))
            .map((item)=><button className="button subtle" type="button" key={item.label} onClick={()=>onConvert(record,item)}>
              {item.label}<Glyph name="right" size={16}/></button>)}</div>:null}
        {related.length > 0 ? <section className="panel-gap"><h3>Linked work</h3><div className="feed-list linked">
          {related.map((row)=><button className="feed-item" key={row.id} onClick={()=>onOpen(row)}>
            <span><strong>{row.title}</strong><small>{labelFor(row.kind)}</small></span><Status value={row.status}/></button>)}
        </div></section>:null}
      </>:null}
      {tab==="activity" && id ? <>
        {operator&&detail?.feedback?.rating?<p className="notice">Tenant service feedback · {detail.feedback.rating} of 5</p>:null}
        <section>
          <div className="section-heading"><div><h3>Activity</h3><p>Recent updates to this item.</p></div></div>
          {detail?.events.length ? <ol className="timeline">{detail.events.map((event)=><li key={event.id}>
            <span className="timeline-mark"/><div><strong>{labelFor(event.type)}</strong>
              <small>{displayDate(event.created_at,zone)}{typeof event.detail.to === "string" ? " · "+labelFor(event.detail.to) : ""}</small>
              {typeof event.detail.message === "string" ? <p>{event.detail.message}</p>:null}
            </div>
          </li>)}</ol>:<p className="muted">{detail?"No activity yet.":"Loading activity…"}</p>}
        </section>
        {profile.role!=="customer" ? <section className="pad-divider">
          <h3>Attachments</h3>
          {detail?.files.length ? <div className="attachment-list">{detail.files.map((file)=><a className="button subtle small" href={"/api/file?id="+file.id}
            key={file.id}><Glyph name="download" size={16}/>{file.filename}</a>)}</div>:<p className="muted">No attachments yet.</p>}
          {editable ? <label className="field"><span>Attach photo or PDF</span><input type="file" disabled={busy}
            accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event)=>{const file=event.target.files?.[0];if(file)void upload(file);}}/>
            <small>Up to 4 MB per file.</small></label>:null}
        </section>:null}
      </>:null}
      {tab==="customer" && record && operator ? <>
        <section><h3>Customer link</h3><p>Share a link to this item, its status, and any available approvals or payments.</p>
          <div className="actions"><button className="button primary" disabled={busy} onClick={makeShare}><Glyph name="right" size={16}/> Create customer link</button>
            {share ? <Link className="button subtle" href={share} target="_blank">Open customer link</Link>:null}</div>
          {share ? <input aria-label="Customer link" className="share-url" readOnly value={share}/>:null}
        </section>
        {entity.payments?.length ? <section className="pad-divider">
          <h3>Payments</h3>
          <div className="totals"><div><span>Total</span><strong>{Money(record.amount_cents)}</strong></div>
            <div><span>Paid</span><strong>{Money(numberValue(record.data.paid_cents))}</strong></div></div>
          {lineItems(record.data.line_items).length ? <p className="muted">See the document for its itemized subtotal.</p>:null}
          {!checkout ? <div className="actions">
            {allowedPayments(entity,record).map((rule)=><button className="button subtle" key={rule.purpose}
              disabled={busy||mode==="disabled"} onClick={()=>start(rule.purpose)}>{rule.label} · {Money(rule.amount)}</button>)}
          </div>:<div className="notice"><p>Local test checkout · {Money(checkout.amount)}</p>
            <button className="button primary" disabled={busy} onClick={complete}>Complete test payment</button></div>}
          {detail?.payments.length ? <ul className="payment-list">{detail.payments.map((item)=><li key={item.id}>
            <span>{labelFor(item.purpose)} · {Money(item.amount)}{item.refunded ? " · refunded "+Money(item.refunded):""}</span>
            <Status value={item.status}/>
            {["owner","manager"].includes(profile.role) && ["paid","issue"].includes(item.status) && item.provider_intent && item.refunded<item.amount ?
              <button className="button small subtle" onClick={()=>{setRefund(item.id);setRefundAmount("");}}>Refund</button>:null}
          </li>)}</ul>:null}
          {subscribed && record.kind==="pass" && record.status!=="ended" && ["owner","manager"].includes(profile.role) ? <div className="actions">
            {record.status==="active" ? <button type="button" className="button subtle" disabled={busy} onClick={()=>setBillingAction("pause")}>Pause billing</button>:null}
            {record.status==="paused" ? <button type="button" className="button subtle" disabled={busy} onClick={()=>setBillingAction("resume")}>Resume billing</button>:null}
            <button type="button" className="button subtle" disabled={busy} onClick={()=>setBillingAction("cancel")}>End subscription</button>
          </div>:null}
          {billingAction ? <div className="notice panel-gap">
            <p>Confirm {billingAction==="cancel"?"ending this subscription":billingAction+" billing"}.</p>
            <div className="actions"><button type="button" className="button primary" disabled={busy} onClick={manageBilling}>Confirm billing change</button>
              <button type="button" className="button subtle" onClick={()=>setBillingAction(null)}>Back</button></div>
          </div>:null}
          {refund ? <form onSubmit={requestRefund} className="panel pad nested-form">
            <label className="field"><span>Refund amount (blank for remaining)</span><input type="number" min="0.01" step="0.01"
              value={refundAmount} onChange={(event)=>setRefundAmount(event.target.value)}/></label>
            <div className="actions"><button className="button primary" disabled={busy}>Confirm refund</button>
              <button className="button subtle" type="button" onClick={()=>setRefund("")}>Back</button></div>
          </form>:null}
        </section>:null}
        <section className="pad-divider">
          <h3>Send a reminder or update</h3>
          <form onSubmit={send}>
            <div className="form-grid">
              <div className="field">
                <label className="field-label" htmlFor="record-message-channel">Channel</label>
                <select id="record-message-channel" name="channel"><option value="email">Email</option><option value="sms">SMS</option></select>
              </div>
              <label className="field"><span>Send at (optional)</span><input type="datetime-local" name="due"/></label>
              <label className="field wide"><span>Subject</span><input name="subject" defaultValue={"Update on "+record.title} required maxLength={150}/></label>
              <div className="field wide">
                <label className="field-label" htmlFor="record-message-body">Message</label>
                <textarea id="record-message-body" name="body" required rows={3} maxLength={3200} aria-describedby="record-message-length"/>
                <small id="record-message-length">SMS is limited to 1,600 characters including the customer link and opt-out text.</small>
              </div>
              <label className="toggle-line wide"><input name="link" type="checkbox" defaultChecked/><span>Include customer link</span></label>
            </div>
            <div className="actions"><button className="button primary" disabled={busy||((!record.customer_id || legacyRequestLink) && !hasRequesterEmail)} type="submit">Queue message</button>
              {mode==="demo"?<button type="button" className="button subtle" disabled={busy} onClick={()=>{
                void run(async()=>{setLoading(true);try{await requestJson("outbox/run",{});await updateDetails();setNotice("Local queue processed.");}
                finally{setLoading(false);}});
              }}>{loading?"Processing…":"Process local queue"}</button>:null}
            </div>
          </form>
          {detail?.messages.length ? <ul className="payment-list">{detail.messages.map((item)=><li key={item.id}>
            <span><strong>{item.subject}</strong><small>{labelFor(item.channel)} · {item.recipient}</small>{item.last_error ? <small>{item.last_error}</small>:null}</span>
            <Status value={item.status}/></li>)}</ul>:null}
        </section>
      </>:null}
    </div>
    <footer className="drawer-footer">
      <button className="button subtle" onClick={onClose}>Close</button>
      {tab==="details" && editable ? <button className="button primary" form="record-form" type="submit" disabled={busy}>
        {busy?"Saving…":record?"Save changes":"Create "+entity.label.toLowerCase()}
      </button>:null}
    </footer>
  </dialog>;
}
