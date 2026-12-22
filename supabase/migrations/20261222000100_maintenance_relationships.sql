-- Preserve legacy rows while validating new or changed relationships.
create index app_intake_record on public.app_intake(record_id);
create function public.app_property_contact_ids(p_property uuid,p_customers uuid[])
returns uuid[] language sql stable set search_path='' as $$
  select coalesce(array_agg(contact.id),'{}'::uuid[])
  from public.app_records contact
  where contact.kind='customer' and (p_customers is null or contact.id=any(p_customers)) and (
    contact.location_id=p_property or exists (
      select 1 from public.app_records unit where unit.kind='unit' and unit.location_id=p_property and (
        unit.customer_id=contact.id or exists (
          select 1 from public.app_records occupancy where occupancy.kind='occupancy'
          and occupancy.status<>'archived' and occupancy.parent_id=unit.id
          and occupancy.location_id=p_property and occupancy.customer_id=contact.id
        )
      )
    )
  )
$$;
-- Mutations of trusted associations and their consumers share the same
-- transaction lock for each property/contact pair.
create function public.app_lock_property_contacts(p_property uuid,p_customer uuid,p_other_property uuid default null,p_other_customer uuid default null)
returns void language plpgsql set search_path='' as $$
declare lock_key bigint;
begin
  for lock_key in select distinct hashtextextended(property::text||':'||customer::text,69)
    from (values(p_property,p_customer),(p_other_property,p_other_customer)) contexts(property,customer)
    where property is not null and customer is not null order by 1 loop
    perform pg_advisory_xact_lock(lock_key);
  end loop;
end
$$;
create function public.app_work_matches_request(request public.app_records,work public.app_records)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(request.kind='request' and work.kind='ticket' and work.parent_id=request.id
    and work.location_id is not distinct from request.location_id
    and work.customer_id is not distinct from request.customer_id
    and (nullif(request.data->>'unit','') is null or work.data->>'unit'=request.data->>'unit'),false)
$$;
create function public.app_cost_matches_work(work public.app_records,cost public.app_records)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(work.kind='ticket' and cost.kind='work_cost' and cost.parent_id=work.id
    and cost.location_id is not distinct from work.location_id
    and (cost.customer_id is null or cost.customer_id=work.customer_id),false)
$$;
-- Legacy rows remain available to authorized staff for correction, but cannot
-- enter guest-facing or financial projections with inconsistent context.
create function public.app_valid_maintenance_context(item public.app_records)
returns boolean language plpgsql stable set search_path='' as $$
declare parent public.app_records;
begin
  if item.id is null then return false; end if;
  if item.kind='work_cost' then
    select * into parent from public.app_records where id=item.parent_id;
    if not public.app_cost_matches_work(parent,item) then return false; end if;
    return public.app_valid_maintenance_context(parent);
  end if;
  if item.kind not in ('request','ticket','occupancy') then return true; end if;
  if item.kind='occupancy' then
    return exists(select 1 from public.app_records where id=item.parent_id and kind='unit' and location_id is not distinct from item.location_id);
  end if;
  if nullif(item.data->>'unit','') is not null and not exists (
    select 1 from public.app_records where id=(case when item.data->>'unit' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (item.data->>'unit')::uuid end) and kind='unit' and location_id is not distinct from item.location_id
  ) then return false; end if;
  if item.kind='ticket' and item.parent_id is not null then
    select * into parent from public.app_records where id=item.parent_id;
    if not public.app_work_matches_request(parent,item) then return false; end if;
    return public.app_valid_maintenance_context(parent);
  end if;
  if item.kind='request' and exists(select 1 from public.app_intake where record_id=item.id) then
    return coalesce(item.customer_id=any(public.app_property_contact_ids(item.location_id,array[item.customer_id])),false);
  end if;
  return true;
end
$$;
create function public.app_valid_maintenance_ids(p_ids uuid[])
returns uuid[] language sql stable set search_path='' as $$
  select coalesce(array_agg(item.id),'{}'::uuid[]) from public.app_records item
  where item.id=any(p_ids) and public.app_valid_maintenance_context(item)
$$;
create function public.app_property_tenant_choices(p_property uuid)
returns table(id uuid,title text) language sql stable set search_path='' as $$
  select contact.id,contact.title from public.app_records contact
  where contact.kind='customer' and contact.status='active'
    and contact.id=any(public.app_property_contact_ids(p_property,null))
  order by contact.title,contact.id limit 1000
$$;
revoke all on function public.app_property_contact_ids(uuid,uuid[]),
  public.app_lock_property_contacts(uuid,uuid,uuid,uuid),
  public.app_work_matches_request(public.app_records,public.app_records),
  public.app_cost_matches_work(public.app_records,public.app_records),
  public.app_valid_maintenance_context(public.app_records),public.app_valid_maintenance_ids(uuid[]),
  public.app_property_tenant_choices(uuid) from public,anon,authenticated;
grant execute on function public.app_property_contact_ids(uuid,uuid[]),
  public.app_lock_property_contacts(uuid,uuid,uuid,uuid),
  public.app_work_matches_request(public.app_records,public.app_records),
  public.app_cost_matches_work(public.app_records,public.app_records),
  public.app_valid_maintenance_context(public.app_records),public.app_valid_maintenance_ids(uuid[]),
  public.app_property_tenant_choices(uuid) to service_role;

create function public.app_validate_maintenance_relationships()
returns trigger language plpgsql set search_path='' as $$
declare
  parent public.app_records;
  referenced public.app_records;
  field text;
begin
  if new.kind not in ('unit','request','ticket','work_cost','occupancy','inspection','asset','preventive') then return new; end if;
  -- The versioned save uses INSERT ON CONFLICT. If this is an existing
  -- record, the subsequent UPDATE trigger validates only its changed context.
  if tg_op='INSERT' then
    perform id from public.app_records where id=new.id for update;
    if found then return new; end if;
  end if;
  if new.customer_id is not null and (tg_op='INSERT' or old.customer_id is distinct from new.customer_id)
    and not exists(select 1 from public.app_records where id=new.customer_id and kind='customer') then
    raise exception 'RELATION: Choose a valid tenant.';
  end if;
  if tg_op='INSERT' or old.parent_id is distinct from new.parent_id or old.location_id is distinct from new.location_id
    or old.customer_id is distinct from new.customer_id or old.data->>'unit' is distinct from new.data->>'unit' then
    if new.parent_id is not null or new.kind in ('work_cost','occupancy') then
      if new.kind='ticket' and tg_op='UPDATE' then
        perform id from public.app_records where id in (old.parent_id,new.parent_id) order by id for update;
      end if;
      select * into parent from public.app_records where id=new.parent_id for update;
      if new.kind='ticket' and not public.app_work_matches_request(parent,new)
        or new.kind='work_cost' and not public.app_cost_matches_work(parent,new)
        or new.kind='occupancy' and (parent.kind is distinct from 'unit' or parent.location_id is distinct from new.location_id
          or new.customer_id is null or nullif(new.data->>'unit','') is not null and new.data->>'unit'<>parent.id::text)
      then raise exception 'RELATION: The linked records must have matching property and tenant context.'; end if;
    end if;
    if tg_op='UPDATE' and (
      new.kind='request' and exists (select 1 from public.app_records child where child.parent_id=new.id
        and public.app_work_matches_request(old,child) and not public.app_work_matches_request(new,child))
      or new.kind='ticket' and exists(select 1 from public.app_records child where child.parent_id=new.id
        and public.app_cost_matches_work(old,child) and not public.app_cost_matches_work(new,child))
    ) then raise exception 'RELATION: Resolve the existing linked records before changing their context.'; end if;
    if tg_op='UPDATE' and new.kind='unit' and old.location_id is distinct from new.location_id and exists(
      select 1 from public.app_records child where child.location_id=old.location_id
      and (child.kind='occupancy' and child.parent_id=new.id or child.data->>'unit'=new.id::text)
    ) then raise exception 'RELATION: Resolve the existing unit relationships before moving this unit.'; end if;
  end if;
  foreach field in array array['unit','asset','preventive','vendor','team','procedure'] loop
    if nullif(new.data->>field,'') is null then continue; end if;
    if tg_op='UPDATE' and old.data->>field is not distinct from new.data->>field and old.location_id is not distinct from new.location_id then continue; end if;
    select * into referenced from public.app_records where id=(new.data->>field)::uuid for share;
    if referenced.id is null or referenced.kind<>(case when field='vendor' then 'vendor_company' when field='team' then 'maintenance_team' else field end)
      or (field='unit' or referenced.location_id is not null) and referenced.location_id is distinct from new.location_id then
      raise exception 'RELATION: Choose linked records at the same property.';
    end if;
  end loop;
  return new;
end
$$;
revoke all on function public.app_validate_maintenance_relationships() from public,anon,authenticated;
create trigger app_validate_maintenance_relationships before insert or update on public.app_records
  for each row execute function public.app_validate_maintenance_relationships();


create or replace function public.app_write_record(p_actor uuid,p_row jsonb,p_resources uuid[] default '{}',
  p_quantity integer default 1,p_credit uuid default null,p_event jsonb default '{}',
  p_role text default null,p_location uuid default null)
returns public.app_records language plpgsql set search_path='' as $$
declare
  caller public.app_profiles;
  prior public.app_records;
  proposed public.app_records;
begin
  if p_actor is not null then
    select * into caller from public.app_profiles where id=p_actor for share;
    proposed:=jsonb_populate_record(null::public.app_records,p_row);
    if proposed.kind='occupancy' then
      perform id from public.app_records where id=proposed.parent_id and kind='unit' for update;
    end if;
    select * into prior from public.app_records where id=proposed.id for update;
    if caller.role in ('manager','staff') and caller.location_id is not null and proposed.kind in ('unit','occupancy') then
      perform public.app_lock_property_contacts(prior.location_id,prior.customer_id,proposed.location_id,proposed.customer_id);
    end if;
    if caller.id is null or caller.role is distinct from p_role or caller.location_id is distinct from p_location
      or not public.app_can_operate_record(caller,proposed)
      or (prior.id is not null and not public.app_can_operate_record(caller,prior))
      or (caller.role='vendor' and (prior.kind is distinct from 'ticket' or proposed.kind<>'ticket')) then
      raise exception 'ACCESS: You no longer have access to change this record.';
    end if;
    if caller.role in ('manager','staff') and caller.location_id is not null and proposed.customer_id is not null
      and (prior.id is null or prior.customer_id is distinct from proposed.customer_id or prior.location_id is distinct from proposed.location_id
        or prior.parent_id is distinct from proposed.parent_id or proposed.kind='occupancy' and prior.status='archived' and proposed.status<>'archived')
      and not proposed.customer_id=any(public.app_property_contact_ids(caller.location_id,array[proposed.customer_id])) then
      raise exception 'ACCESS: Choose a tenant associated with your assigned property.';
    end if;
  end if;
  return public.app_save_record(p_actor,p_row,p_resources,p_quantity,p_credit,p_event);
end
$$;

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
  if found_record.id is not null then return found_record; end if;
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
  insert into public.app_portal_links(token_hash,record_id,expires_at)
    values (p_token_hash,saved.id,p_token_expires);
  insert into public.app_intake(id,bucket,record_id) values (p_key,p_bucket,saved.id);
  return saved;
end
$$;

create or replace function public.app_sync_maintenance_request()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
declare
  request_row public.app_records;
  active_work boolean;
  completed_work boolean;
  new_status text;
  request_id uuid;
  prior_parent uuid;
begin
  if new.kind<>'ticket' then return new; end if;
  if tg_op='UPDATE' then
    prior_parent:=old.parent_id;
    if new.status=old.status and new.parent_id is not distinct from prior_parent
      and new.customer_id is not distinct from old.customer_id and new.location_id is not distinct from old.location_id
      and new.data->>'unit' is not distinct from old.data->>'unit' then return new; end if;
  end if;
  for request_id in select distinct id from unnest(array[prior_parent,new.parent_id]) id where id is not null order by id loop
  select * into request_row from public.app_records where id=request_id and kind='request' for update;
  if request_row.id is null or request_row.status not in ('accepted','resolved') then continue; end if;
  if not (public.app_work_matches_request(request_row,new) and public.app_valid_maintenance_context(new)) then
    if tg_op='INSERT' then continue; end if;
    if not (public.app_work_matches_request(request_row,old) and public.app_valid_maintenance_context(old)) then continue; end if;
  end if;
  select exists(select 1 from public.app_records child where parent_id=request_row.id and public.app_work_matches_request(request_row,child)
      and public.app_valid_maintenance_context(child)
      and status not in ('completed','closed','cancelled')),
    exists(select 1 from public.app_records child where parent_id=request_row.id and public.app_work_matches_request(request_row,child)
      and public.app_valid_maintenance_context(child) and status in ('completed','closed'))
    into active_work,completed_work;
  new_status:=case when not active_work and completed_work then 'resolved' else 'accepted' end;
  if new_status<>request_row.status then
    update public.app_records set status=new_status,version=version+1,updated_at=now(),
      data=case when new_status='resolved' then data||jsonb_build_object('completed_at',now()) else data-'completed_at' end
      where id=request_row.id;
    insert into public.app_events(record_id,type,detail)
      values(request_row.id,'work_order_progress',jsonb_build_object('from',request_row.status,'to',new_status,'work_order',new.id));
  end if;
  end loop;
  return new;
end;
$$;
drop trigger app_track_request_progress on public.app_records;
create trigger app_track_request_progress after insert or update of status,parent_id,customer_id,location_id,data on public.app_records
  for each row execute function public.app_sync_maintenance_request();

create or replace function public.app_maintenance_report_rows(p_property uuid,p_from timestamptz,p_through timestamptz)
returns table(item jsonb,priority text,reopened_at timestamptz)
language sql stable set search_path=public,pg_catalog as $$
  select to_jsonb(record),coalesce(parent.data->>'priority',record.data->>'priority','Routine'),reopening.stamp
  from public.app_records record
  left join public.app_records parent on record.kind='work_cost' and parent.id=record.parent_id and public.app_cost_matches_work(parent,record)
  left join lateral (
    select min(event.created_at) as stamp
    from public.app_events event
    where record.kind='ticket' and event.record_id=record.id and event.type='status_changed'
      and event.detail->>'from'='completed' and event.detail->>'to'='in_progress'
      and event.created_at>=p_from and event.created_at<p_through
  ) reopening on true
  where (p_property is null or record.location_id=p_property) and public.app_valid_maintenance_context(record)
    and (
      (record.kind='request' and (record.status not in ('resolved','declined','cancelled')
        or record.created_at>=p_from and record.created_at<p_through
        or (record.data->>'completed_at')::timestamptz>=p_from and (record.data->>'completed_at')::timestamptz<p_through))
      or (record.kind='ticket' and (
        (record.data->>'completed_at')::timestamptz>=p_from and (record.data->>'completed_at')::timestamptz<p_through
        or record.data ? 'preventive' and coalesce(record.starts_at,record.created_at)>=p_from and coalesce(record.starts_at,record.created_at)<p_through
        or reopening.stamp is not null))
      or (record.kind='work_cost' and parent.id is not null and record.status='posted' and (
        coalesce((record.data->>'posted_at')::timestamptz,record.created_at)>=p_from and coalesce((record.data->>'posted_at')::timestamptz,record.created_at)<p_through
        or record.data->>'cost_type'='Labor' and record.starts_at>=p_from and record.starts_at<p_through))
    )
  order by record.id
$$;

create or replace function public.app_maintenance_billback_totals(p_orders uuid[])
returns table(order_id uuid,total bigint)
language sql stable set search_path=public,pg_catalog as $$
  select cost.parent_id,sum(cost.amount_cents)
  from public.app_records cost join public.app_records work on work.id=cost.parent_id
    and public.app_cost_matches_work(work,cost)
  where cost.kind='work_cost' and cost.status='posted' and cost.parent_id=any(p_orders)
    and public.app_valid_maintenance_context(work)
  group by cost.parent_id
$$;
