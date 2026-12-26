-- A current occupancy takes precedence over the suite's tenant assignment.
create function public.app_current_request_tenant(p_customer uuid,p_unit uuid,p_property uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1
    from public.app_records selected
    join public.app_records suite on suite.kind='unit' and suite.status='active' and suite.location_id=selected.location_id
      and (suite.id=selected.id or selected.data->>'unit_type'='Shared area')
    join public.app_records property on property.id=selected.location_id and property.kind='location'
    join public.app_records tenant on tenant.id=p_customer and tenant.kind='customer' and tenant.status='active'
    left join public.app_records occupancy on occupancy.kind='occupancy' and occupancy.status='active'
      and occupancy.parent_id=suite.id and occupancy.location_id=property.id
      and (now() at time zone coalesce(property.data->>'timezone','America/Los_Angeles'))::date
        <@ daterange((occupancy.data->>'move_in')::date,(occupancy.data->>'move_out')::date,'[)')
    where selected.id=p_unit and selected.kind='unit' and selected.status='active' and selected.location_id=p_property
      and coalesce(occupancy.customer_id,suite.customer_id)=tenant.id
  );
$$;

revoke all on function public.app_current_request_tenant(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.app_current_request_tenant(uuid,uuid,uuid) to service_role;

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
        and public.app_current_request_tenant(p.customer_id,(p_row->'data'->>'unit')::uuid,(p_row->>'location_id')::uuid);
    p_row := (p_row - 'customer_id') || jsonb_build_object('data',
      (coalesce(p_row->'data','{}') - 'customer') || jsonb_build_object(
        'requester_name',p_contact->'name','requester_email',p_contact->'email',
        'requester_phone',p_contact->'phone','requester_sms_consent',p_contact->'sms_consent'));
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

create function public.app_check_request_tenant()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.customer_id is not null
    and (new.customer_id,new.location_id,new.data->>'unit') is distinct from
      (old.customer_id,old.location_id,old.data->>'unit')
    and not public.app_current_request_tenant(new.customer_id,(new.data->>'unit')::uuid,new.location_id) then
    raise exception 'TENANT_LINK: Choose a current tenant for this suite or shared area.';
  end if;
  return new;
end
$$;

revoke all on function public.app_check_request_tenant() from public,anon,authenticated;
create trigger app_verify_request_tenant before update of customer_id,location_id,data on public.app_records
for each row when (new.kind='request' and new.data ? 'requester_email') execute function public.app_check_request_tenant();
