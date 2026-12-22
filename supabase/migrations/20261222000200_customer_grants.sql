-- Unbound links from earlier releases cannot be attributed to a verified recipient.
alter table public.app_portal_links
  add column bound boolean not null default false,
  add column customer_id uuid,
  add column location_id uuid,
  add column requires_property_contact boolean not null default false;
update public.app_portal_links set expires_at=least(expires_at,clock_timestamp());
create index app_portal_record on public.app_portal_links(record_id);
create index app_portal_customer on public.app_portal_links(customer_id) where bound;
alter table public.app_maintenance_preferences
  add column context_valid boolean not null default true,
  add column requires_property_contact boolean not null default false;
update public.app_maintenance_preferences set context_valid=false;

create function public.app_expire_customer_grants()
returns trigger language plpgsql set search_path='' as $$
begin
  if old.customer_id is distinct from new.customer_id or old.location_id is distinct from new.location_id then
    update public.app_portal_links set expires_at=least(expires_at,clock_timestamp())
      where record_id=new.id and expires_at>clock_timestamp();
    update public.app_maintenance_preferences set context_valid=false where record_id=new.id;
  end if;
  if old.kind='customer' and (old.data->>'email' is distinct from new.data->>'email'
    or old.data->>'phone' is distinct from new.data->>'phone' or old.status is distinct from new.status
    or old.location_id is distinct from new.location_id) then
    update public.app_portal_links set expires_at=least(expires_at,clock_timestamp())
      where bound and customer_id=new.id and expires_at>clock_timestamp();
    update public.app_maintenance_preferences preferences set context_valid=false
      from public.app_records item where item.id=preferences.record_id and item.customer_id=new.id;
  end if;
  return new;
end
$$;
revoke all on function public.app_expire_customer_grants() from public,anon,authenticated;
create trigger app_expire_customer_grants after update of customer_id,location_id,data,status on public.app_records
  for each row execute function public.app_expire_customer_grants();

create function public.app_issue_portal(p_record uuid,p_version integer,p_hash text,p_expires timestamptz,p_actor uuid default null,
  p_require_contact boolean default false)
returns void language plpgsql set search_path='' as $$
declare item public.app_records; caller public.app_profiles; require_contact boolean;
begin
  if p_actor is not null then
    select * into caller from public.app_profiles where id=p_actor for share;
  end if;
  select * into item from public.app_records where id=p_record for update;
  if item.id is null or item.version is distinct from p_version then
    raise exception 'STALE: This record changed. Refresh it before issuing a link.';
  end if;
  perform public.app_lock_property_contacts(item.location_id,item.customer_id);
  if not public.app_valid_maintenance_context(item) then
    raise exception 'RELATION: Review the linked property and tenant before sharing.';
  end if;
  if p_actor is not null and (caller.role not in ('owner','manager','staff') or not public.app_can_operate_record(caller,item)) then
    raise exception 'ACCESS: You do not have access to share this record.';
  end if;
  require_contact:=p_require_contact or coalesce(caller.role in ('manager','staff') and caller.location_id is not null and item.customer_id is not null,false);
  if require_contact and not coalesce(item.customer_id=any(public.app_property_contact_ids(item.location_id,array[item.customer_id])),false) then
    raise exception 'ACCESS: Review the tenant association with an installation manager.';
  end if;
  if item.customer_id is not null then
    perform id from public.app_records where id=item.customer_id and kind='customer' and status='active' for share;
    if not found then raise exception 'RELATION: Choose an active tenant before sharing.'; end if;
  end if;
  if p_expires<=clock_timestamp() then
    raise exception 'RELATION: Choose a valid link expiration.';
  end if;
  insert into public.app_portal_links(token_hash,record_id,expires_at,bound,customer_id,location_id,requires_property_contact)
    values(p_hash,item.id,least(p_expires,clock_timestamp()+interval '30 days'),true,item.customer_id,item.location_id,require_contact);
end
$$;

-- Lock the authoritative record and contact before validating the grant. Guest
-- mutations call this inside their own transaction, so reassignment and use serialize.
create function public.app_resolve_portal(p_hash text,p_record uuid default null,p_version integer default null)
returns public.app_records language plpgsql set search_path='' as $$
declare item public.app_records; target uuid;
begin
  select record_id into target from public.app_portal_links where token_hash=p_hash and bound and expires_at>clock_timestamp();
  if target is null or p_record is not null and target<>p_record then
    raise exception 'NOT_FOUND: This link is missing or expired. Ask the business for a new link.';
  end if;
  select * into item from public.app_records where id=target for update;
  perform public.app_lock_property_contacts(item.location_id,item.customer_id);
  if item.customer_id is not null then
    perform id from public.app_records where id=item.customer_id and kind='customer' and status='active' for share;
    if not found then raise exception 'NOT_FOUND: This link is missing or expired. Ask the business for a new link.'; end if;
  end if;
  if item.id is null or not public.app_valid_maintenance_context(item) or not exists(select 1 from public.app_portal_links where token_hash=p_hash and record_id=item.id
    and bound and expires_at>clock_timestamp() and customer_id is not distinct from item.customer_id
    and location_id is not distinct from item.location_id and (not requires_property_contact
      or item.customer_id=any(public.app_property_contact_ids(item.location_id,array[item.customer_id])))) then
    raise exception 'NOT_FOUND: This link is missing or expired. Ask the business for a new link.';
  end if;
  if p_version is not null and item.version<>p_version then
    raise exception 'STALE: This record changed. Refresh the link before continuing.';
  end if;
  return item;
end
$$;

create function public.app_portal_write(p_hash text,p_record uuid,p_version integer,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_event jsonb)
returns public.app_records language plpgsql set search_path='' as $$
declare item public.app_records;
begin
  item:=public.app_resolve_portal(p_hash,p_record,p_version);
  if item.kind in ('request','ticket') and p_row->>'status'='cancelled' and item.status<>'new' then
    raise exception 'STALE: Cancellation is no longer available.';
  end if;
  if (p_row->>'id')::uuid<>item.id and not (item.kind='reservation' and p_row->>'kind'='change_request'
    and (p_row->>'parent_id')::uuid=item.id) then
    raise exception 'ACCESS: The link does not authorize this record.';
  end if;
  if (p_row->>'id')::uuid=item.id and (p_row->>'kind' is distinct from item.kind
    or (p_row->>'customer_id')::uuid is distinct from item.customer_id
    or (p_row->>'location_id')::uuid is distinct from item.location_id
    or (p_row->>'parent_id')::uuid is distinct from item.parent_id
    or p_row->'data'->>'unit' is distinct from item.data->>'unit') then
    raise exception 'ACCESS: This link cannot change record context.';
  end if;
  return public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,p_event);
end
$$;

create function public.app_portal_message(p_hash text,p_record uuid,p_version integer,p_message text)
returns void language plpgsql set search_path='' as $$
declare item public.app_records;
begin
  item:=public.app_resolve_portal(p_hash,p_record,p_version);
  if item.status in ('cancelled','refunded','closed','completed','expired') then
    raise exception 'STALE: Messaging is no longer available.';
  end if;
  insert into public.app_events(record_id,type,detail)
    values(item.id,'guest_message',jsonb_build_object('message',p_message));
end
$$;

create function public.app_portal_preferences(p_hash text,p_record uuid,p_version integer,p_enabled boolean,p_rating integer,p_feedback text)
returns void language plpgsql set search_path='' as $$
declare item public.app_records; require_contact boolean;
begin
  item:=public.app_resolve_portal(p_hash,p_record,p_version);
  if item.kind not in ('request','ticket') or p_rating is not null and item.status not in ('completed','closed','resolved') then
    raise exception 'STALE: These preferences are no longer available.';
  end if;
  if p_enabled is not null or p_rating is not null then
    update public.app_maintenance_preferences set reminders=false,rating=null,feedback=null,context_valid=true,requires_property_contact=false
      where record_id=item.id and not context_valid;
  end if;
  select requires_property_contact into require_contact from public.app_portal_links where token_hash=p_hash;
  if p_enabled is not null then
    insert into public.app_maintenance_preferences(record_id,reminders,requires_property_contact) values(item.id,p_enabled,require_contact)
      on conflict(record_id) do update set reminders=excluded.reminders,
        requires_property_contact=app_maintenance_preferences.requires_property_contact or excluded.requires_property_contact;
  end if;
  if p_rating is not null then
    insert into public.app_maintenance_preferences(record_id,rating,feedback,requires_property_contact) values(item.id,p_rating,p_feedback,require_contact)
      on conflict(record_id) do update set rating=excluded.rating,feedback=excluded.feedback,
        requires_property_contact=app_maintenance_preferences.requires_property_contact or excluded.requires_property_contact;
  end if;
end
$$;

create function public.app_portal_attachment(p_hash text,p_record uuid,p_version integer,p_path text,p_filename text,p_mime text)
returns uuid language plpgsql set search_path='' as $$
declare item public.app_records; attachment uuid;
begin
  item:=public.app_resolve_portal(p_hash,p_record,p_version);
  if item.kind not in ('request','ticket') or item.status not in ('new','triaged','accepted','scheduled','in_progress') then
    raise exception 'ACCESS: This request is closed to photo uploads.';
  end if;
  if (select count(*) from public.app_files where record_id=item.id)>=20 then
    raise exception 'RELATION: This item already has 20 attachments.';
  end if;
  insert into public.app_files(record_id,path,filename,mime) values(item.id,p_path,p_filename,p_mime)
    returning id into attachment;
  return attachment;
end
$$;

create function public.app_operator_attachment(p_actor uuid,p_record uuid,p_version integer,p_path text,p_filename text,p_mime text,p_step text)
returns uuid language plpgsql set search_path='' as $$
declare caller public.app_profiles; item public.app_records; attachment uuid;
begin
  select * into caller from public.app_profiles where id=p_actor for share;
  select * into item from public.app_records where id=p_record for update;
  if not public.app_can_operate_record(caller,item) then raise exception 'ACCESS: You no longer have upload access.'; end if;
  if item.version is distinct from p_version then raise exception 'STALE: This record changed. Refresh before uploading.'; end if;
  if (select count(*) from public.app_files where record_id=item.id)>=20 then
    raise exception 'RELATION: This item already has 20 attachments.';
  end if;
  insert into public.app_files(record_id,path,filename,mime,procedure_step)
    values(item.id,p_path,p_filename,p_mime,p_step) returning id into attachment;
  return attachment;
end
$$;

revoke all on function public.app_issue_portal(uuid,integer,text,timestamptz,uuid,boolean),
  public.app_resolve_portal(text,uuid,integer),public.app_portal_write(text,uuid,integer,jsonb,uuid[],integer,uuid,jsonb),
  public.app_portal_message(text,uuid,integer,text),public.app_portal_preferences(text,uuid,integer,boolean,integer,text),
  public.app_portal_attachment(text,uuid,integer,text,text,text),
  public.app_operator_attachment(uuid,uuid,integer,text,text,text,text) from public,anon,authenticated;
grant execute on function public.app_issue_portal(uuid,integer,text,timestamptz,uuid,boolean),
  public.app_resolve_portal(text,uuid,integer),public.app_portal_write(text,uuid,integer,jsonb,uuid[],integer,uuid,jsonb),
  public.app_portal_message(text,uuid,integer,text),public.app_portal_preferences(text,uuid,integer,boolean,integer,text),
  public.app_portal_attachment(text,uuid,integer,text,text,text),
  public.app_operator_attachment(uuid,uuid,integer,text,text,text,text) to service_role;

create or replace function public.app_create_intake(p_key uuid,p_bucket text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz)
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  found_record public.app_records;
  contact public.app_records;
  saved public.app_records;
  property uuid := (p_row->>'location_id')::uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_bucket,42));
  select r.* into found_record from public.app_records r join public.app_intake i on r.id = i.record_id
    where i.id = p_key and i.bucket = p_bucket;
  if found_record.id is not null then return public.app_resolve_portal(p_token_hash,found_record.id); end if;
  if (select count(*) from public.app_intake where bucket = p_bucket and created_at > now() - interval '15 min') >= 12 then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  if p_row->>'kind'='request' then
    perform id from public.app_records where id=(p_row->'data'->>'unit')::uuid and kind='unit'
      and status='active' and data->>'public'='true' and property is not null and location_id=property for share;
    if not found then raise exception 'RELATION: Choose an available property and unit.'; end if;
  end if;
  if p_contact->>'email' is not null then
    select * into contact from public.app_records where kind = 'customer'
      and status='active' and lower(data->>'email') = lower(p_contact->>'email')
      and (p_row->>'kind'<>'request' or id=any(public.app_property_contact_ids(property,array[id])))
      order by (location_id=property) desc nulls last,created_at,id limit 1 for share;
  end if;
  if contact.id is not null and p_row->>'kind'='request' then
    perform public.app_lock_property_contacts(property,contact.id);
    if not contact.id=any(public.app_property_contact_ids(property,array[contact.id])) then contact:=null; end if;
  end if;
  if contact.id is null and p_contact->>'name' is not null then
    insert into public.app_records(kind,title,status,data,location_id) values
      ('customer',p_contact->>'name','active',p_contact - 'name',case when p_row->>'kind'='request' then property end) returning * into contact;
  end if;
  if contact.id is not null then
    p_row := p_row || jsonb_build_object('customer_id',contact.id,
      'data',coalesce(p_row->'data','{}') || jsonb_build_object('customer',contact.id));
  end if;
  saved := public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,
    jsonb_build_object('origin','public'));
  insert into public.app_intake(id,bucket,record_id) values (p_key,p_bucket,saved.id);
  perform public.app_issue_portal(saved.id,saved.version,p_token_hash,p_token_expires);
  return saved;
end
$$;
