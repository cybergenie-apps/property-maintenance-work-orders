create index app_intake_record on public.app_intake(record_id);

-- An active lease takes precedence. A recorded lease supersedes a stale suite assignment.
create function public.app_request_tenants(p_unit uuid,p_property uuid,p_timezone text,p_staff_property uuid default null)
returns table(id uuid,title text) language sql stable set search_path = '' as $$
  with selected_area as (
    select selected.id,property.id as property_id,
      selected.data->>'unit_type'='Shared area' as shared,
      coalesce(nullif(property.data->>'timezone',''),nullif(p_timezone,''),'America/Los_Angeles') as timezone
    from public.app_records selected
    join public.app_records property on property.id=selected.location_id and property.kind='location'
    where selected.id=p_unit and selected.kind='unit' and selected.status='active' and property.id=p_property
  )
  select tenant.id,tenant.title
  from selected_area area
  join public.app_records suite on suite.kind='unit' and suite.status='active' and suite.location_id=area.property_id
    and (suite.id=area.id or area.shared)
    and suite.data->>'unit_type' is distinct from 'Shared area'
  left join public.app_records occupancy on occupancy.kind='occupancy' and occupancy.status='active'
    and occupancy.parent_id=suite.id and occupancy.location_id=area.property_id
    and (now() at time zone area.timezone)::date
      <@ daterange((occupancy.data->>'move_in')::date,(occupancy.data->>'move_out')::date,'[)')
  join public.app_records tenant on tenant.kind='customer' and tenant.status='active'
    and (tenant.id=occupancy.customer_id or (occupancy.id is null and tenant.id=suite.customer_id and not exists (
      select 1 from public.app_records lease
      where lease.kind='occupancy' and lease.parent_id=suite.id
        and lease.location_id=area.property_id and lease.customer_id=tenant.id
    )))
  where p_staff_property is null or tenant.location_id is null or tenant.location_id=p_staff_property
  union
  -- Use a direct property assignment only when occupancy history does not define the relationship.
  select tenant.id,tenant.title
  from selected_area area
  join public.app_records tenant on tenant.kind='customer' and tenant.status='active' and tenant.location_id=area.property_id
  where area.shared and (p_staff_property is null or tenant.location_id=p_staff_property)
    and not exists (
      select 1 from public.app_records lease where lease.kind='occupancy'
        and lease.location_id=area.property_id and lease.customer_id=tenant.id
    )
  order by title,id;
$$;

revoke all on function public.app_request_tenants(uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.app_request_tenants(uuid,uuid,text,uuid) to service_role;

create or replace function public.app_create_intake(p_key uuid,p_bucket text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz)
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  found_record public.app_records;
  contact_id uuid;
  saved public.app_records;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_bucket,42));
  select r.* into found_record from public.app_records r join public.app_intake i on r.id = i.record_id
    where i.id = p_key and i.bucket = p_bucket;
  if found_record.id is not null then return found_record; end if;
  if (select count(*) from public.app_intake where bucket = p_bucket and created_at > now() - interval '15 min') >= 12 then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  if p_row->>'kind'='request' then
    select p.customer_id into contact_id from public.app_profiles p
      where p.id=(p_contact->>'profile_id')::uuid and p.active and p.role='customer'
        and (p.location_id is null or p.location_id=(p_row->>'location_id')::uuid)
        and exists (select 1 from public.app_request_tenants(
          (p_row->'data'->>'unit')::uuid,(p_row->>'location_id')::uuid,p_row->'data'->>'timezone') where id=p.customer_id);
    p_row := (p_row - 'customer_id') || jsonb_build_object('data',
      (coalesce(p_row->'data','{}') - 'customer') || jsonb_build_object(
        'requester_name',p_contact->'name','requester_email',p_contact->'email',
        'requester_phone',p_contact->'phone','requester_sms_consent',p_contact->'sms_consent',
        'request_priority_at_intake',p_row->'data'->'priority',
        'request_verified_customer',contact_id));
  else
    if p_contact->>'email' is not null then
      select id into contact_id from public.app_records where kind = 'customer'
        and lower(data->>'email') = lower(p_contact->>'email') order by created_at limit 1;
    end if;
    if contact_id is null and p_contact->>'name' is not null then
      insert into public.app_records(kind,title,status,data) values
        ('customer',p_contact->>'name','active',p_contact - 'name') returning id into contact_id;
    end if;
  end if;
  if contact_id is not null then
    p_row := p_row || jsonb_build_object('customer_id',contact_id,
      'data',coalesce(p_row->'data','{}') || jsonb_build_object('customer',contact_id));
  end if;
  saved := public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,
    jsonb_build_object('origin','public'));
  insert into public.app_portal_links(token_hash,record_id,expires_at)
    values (p_token_hash,saved.id,p_token_expires);
  insert into public.app_intake(id,bucket,record_id) values (p_key,p_bucket,saved.id);
  return saved;
end
$$;

create function public.app_work_matches_request_scope(p_request public.app_records,p_work public.app_records)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_request.location_id=p_work.location_id
    and nullif(p_request.data->>'unit','') is not null
    and coalesce(nullif(p_work.data->>'unit',''),p_request.data->>'unit')=p_request.data->>'unit',false);
$$;

create function public.app_request_progress_status(p_request public.app_records,p_public boolean)
returns text language sql stable set search_path = '' as $$
  select case when count(*) filter (where work.status not in ('completed','closed','cancelled'))=0
    and count(*) filter (where work.status in ('completed','closed'))>0 then 'resolved' else 'accepted' end
  from public.app_records work where work.kind='ticket' and work.parent_id=p_request.id
    and (not p_public or public.app_work_matches_request_scope(p_request,work));
$$;

revoke all on function public.app_work_matches_request_scope(public.app_records,public.app_records),
  public.app_request_progress_status(public.app_records,boolean) from public,anon,authenticated;
grant execute on function public.app_work_matches_request_scope(public.app_records,public.app_records),
  public.app_request_progress_status(public.app_records,boolean) to service_role;

create function public.app_check_request_tenant()
returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.app_intake where record_id=new.id) then
    if new.customer_id is not null and not exists (select 1 from public.app_request_tenants(
      (new.data->>'unit')::uuid,new.location_id,new.data->>'timezone') where id=new.customer_id) then
      raise exception 'TENANT_LINK: Choose a current tenant for this suite or shared area.';
    end if;
    new.data := new.data || jsonb_build_object('request_verified_customer',new.customer_id);
    if new.status in ('accepted','resolved') and
      (new.location_id,new.data->>'unit') is distinct from (old.location_id,old.data->>'unit')
      and exists (select 1 from public.app_records where kind='ticket' and parent_id=new.id) then
      new.status := public.app_request_progress_status(new,true);
      if new.status is distinct from old.status then
        new.data := case when new.status='resolved' then new.data||jsonb_build_object('completed_at',now())
          else new.data-'completed_at' end;
      end if;
    end if;
  end if;
  return new;
end
$$;

revoke all on function public.app_check_request_tenant() from public,anon,authenticated;
create trigger app_verify_request_tenant before update of customer_id,location_id,data on public.app_records
for each row when (new.kind='request' and
  (new.customer_id,new.location_id,new.data->>'unit') is distinct from
    (old.customer_id,old.location_id,old.data->>'unit')) execute function public.app_check_request_tenant();

-- A legacy intake may have an account assigned from a typed email. Only a verified
-- tenant can be copied onto new or updated work within the same request scope.
create function public.app_verified_work_tenant(p_request public.app_records,p_work public.app_records)
returns uuid language sql immutable set search_path = '' as $$
  select case when public.app_work_matches_request_scope(p_request,p_work)
    and p_request.data->>'request_verified_customer'=p_request.customer_id::text
    then p_request.customer_id end;
$$;

revoke all on function public.app_verified_work_tenant(public.app_records,public.app_records)
  from public,anon,authenticated;
grant execute on function public.app_verified_work_tenant(public.app_records,public.app_records) to service_role;

create function public.app_bind_request_work_tenant()
returns trigger language plpgsql set search_path = '' as $$
declare
  request_row public.app_records;
begin
  if tg_op='UPDATE' and old.parent_id is distinct from new.parent_id
    and exists (select 1 from public.app_intake where record_id=old.parent_id) then
    raise exception 'TENANT_LINK: Keep the original request on this linked work order.';
  end if;
  select request.* into request_row from public.app_records request
    where request.id=new.parent_id and request.kind='request'
      and exists (select 1 from public.app_intake where record_id=request.id)
    for no key update;
  if found then
    new.customer_id := public.app_verified_work_tenant(request_row,new);
    new.data := new.data || jsonb_build_object('customer',new.customer_id);
  end if;
  return new;
end
$$;

revoke all on function public.app_bind_request_work_tenant() from public,anon,authenticated;
create trigger app_bind_new_request_work_tenant before insert on public.app_records
for each row when (new.kind='ticket' and new.parent_id is not null) execute function public.app_bind_request_work_tenant();
create trigger app_bind_changed_request_work_tenant before update of customer_id,parent_id,location_id,data on public.app_records
for each row when (new.kind='ticket' and
  (new.customer_id,new.parent_id,new.location_id,new.data->>'unit',new.data->>'customer') is distinct from
    (old.customer_id,old.parent_id,old.location_id,old.data->>'unit',old.data->>'customer'))
execute function public.app_bind_request_work_tenant();

create function public.app_sync_request_work_tenants()
returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.app_intake where record_id=new.id) then
    -- Ticket edits lock the ticket before its parent. Roll back a concurrent link edit
    -- so it can be retried without waiting on the ticket while holding the parent.
    perform work.id from public.app_records work where work.kind='ticket' and work.parent_id=new.id
      and work.customer_id is distinct from public.app_verified_work_tenant(new,work) for update nowait;
    update public.app_records work set customer_id=public.app_verified_work_tenant(new,work),version=work.version+1,updated_at=now()
      where work.kind='ticket' and work.parent_id=new.id
        and work.customer_id is distinct from public.app_verified_work_tenant(new,work);
  end if;
  return new;
exception when lock_not_available then
  raise exception 'STALE: A linked work order is being edited. Refresh and try again.';
end
$$;

revoke all on function public.app_sync_request_work_tenants() from public,anon,authenticated;
create trigger app_sync_request_work_tenants after update of customer_id,location_id,data on public.app_records
for each row when (new.kind='request' and
  (new.customer_id,new.location_id,new.data->>'unit') is distinct from
    (old.customer_id,old.location_id,old.data->>'unit'))
execute function public.app_sync_request_work_tenants();


-- Use the same scope for account reads, queued contact messages and request progress.
create function public.app_maintenance_account_allowed(p_record uuid,p_customer uuid)
returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    select item.customer_id is not null and case
      when item.kind='work_cost' and parent.kind='ticket'
        and exists (select 1 from public.app_intake where record_id=parent.parent_id)
        then item.location_id is not distinct from parent.location_id
          and public.app_maintenance_account_allowed(parent.id,p_customer)
      when item.kind='request' and exists (select 1 from public.app_intake where record_id=item.id)
        then item.data->>'request_verified_customer'=item.customer_id::text
      when parent.kind='request' and item.kind='ticket'
        and exists (select 1 from public.app_intake where record_id=parent.id)
        then public.app_verified_work_tenant(parent,item)=item.customer_id
      else true end
    from public.app_records item left join public.app_records parent on parent.id=item.parent_id
    where item.id=p_record and item.customer_id=p_customer
  ),false);
$$;

create function public.app_customer_workspace(p_actor uuid)
returns setof public.app_records language sql stable set search_path = '' as $$
  select item.* from public.app_profiles profile
  join public.app_records item on item.id=profile.customer_id or item.customer_id=profile.customer_id
  where profile.id=p_actor and profile.role='customer' and profile.active
    and (item.id=profile.customer_id or public.app_maintenance_account_allowed(item.id,item.customer_id))
  order by item.created_at desc limit 1000;
$$;

revoke all on function public.app_maintenance_account_allowed(uuid,uuid), public.app_customer_workspace(uuid)
  from public,anon,authenticated;
grant execute on function public.app_maintenance_account_allowed(uuid,uuid), public.app_customer_workspace(uuid) to service_role;

create or replace function public.app_sync_maintenance_request()
returns trigger language plpgsql set search_path = '' as $$
declare
  request_row public.app_records;
  public_request boolean;
  new_status text;
begin
  if new.kind<>'ticket' or new.parent_id is null then return new; end if;
  if tg_op='UPDATE' and new.status=old.status and
    (new.parent_id,new.location_id,new.data->>'unit') is not distinct from
      (old.parent_id,old.location_id,old.data->>'unit') then return new; end if;
  select * into request_row from public.app_records where id=new.parent_id and kind='request' for update;
  if request_row.id is null or request_row.status not in ('accepted','resolved') then return new; end if;
  public_request := exists (select 1 from public.app_intake where record_id=request_row.id);
  if public_request and not public.app_work_matches_request_scope(request_row,new)
    and (tg_op='INSERT' or old.parent_id is distinct from new.parent_id
      or not public.app_work_matches_request_scope(request_row,old)) then return new; end if;
  if not public_request and tg_op='UPDATE' and new.status=old.status then return new; end if;
  new_status := public.app_request_progress_status(request_row,public_request);
  if new_status<>request_row.status then
    update public.app_records set status=new_status,version=version+1,updated_at=now(),
      data=case when new_status='resolved' then data||jsonb_build_object('completed_at',now()) else data-'completed_at' end
      where id=request_row.id;
    insert into public.app_events(record_id,type,detail)
      values(request_row.id,'work_order_progress',jsonb_build_object('from',request_row.status,'to',new_status,'work_order',new.id));
  end if;
  return new;
end;
$$;

drop trigger app_track_request_progress on public.app_records;
create trigger app_track_request_progress
  after insert or update of status,parent_id,location_id,data on public.app_records
  for each row execute function public.app_sync_maintenance_request();
