drop policy staff_records on public.app_records;
create policy staff_records on public.app_records for select to authenticated using (exists (
  select 1 from public.app_profiles p where p.id=(select auth.uid()) and p.active and (
    p.role='owner' or p.role in ('manager','staff') and (
      p.location_id is null or p.location_id=(case when app_records.kind='location' then app_records.id else app_records.location_id end)
    )
  )
));

create function public.app_can_operate_record(p_profile public.app_profiles,p_record public.app_records)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(p_profile.active and p_record.id is not null and (
    p_profile.role='owner' or p_profile.role in ('manager','staff') and (
      p_profile.location_id is null or p_profile.location_id=(case when p_record.kind='location' then p_record.id else p_record.location_id end)
    ) or p_profile.role='vendor' and p_record.kind<>'work_cost' and (
      p_profile.location_id is null or p_profile.location_id=p_record.location_id
    ) and (p_record.assignee_id=p_profile.id or p_record.kind='ticket' and p_record.data->'helper_ids' ? p_profile.id::text)
  ),false)
$$;
revoke all on function public.app_can_operate_record(public.app_profiles,public.app_records) from public,anon,authenticated;
grant execute on function public.app_can_operate_record(public.app_profiles,public.app_records) to service_role;

create or replace function public.app_vendor_work(p_actor uuid)
returns setof public.app_records language sql stable set search_path='' as $$
  select r.* from public.app_records r
  join public.app_profiles p on p.id=p_actor and p.active and p.role='vendor'
  where r.kind<>'work_cost' and public.app_can_operate_record(p,r)
  order by r.created_at desc limit 1000
$$;

-- The service API validates fields and transitions before entering this transaction.
-- Recheck the current profile and both record scopes before the existing versioned save.
create function public.app_write_record(p_actor uuid,p_row jsonb,p_resources uuid[] default '{}',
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
    select * into prior from public.app_records where id=proposed.id;
    if caller.id is null or caller.role is distinct from p_role or caller.location_id is distinct from p_location
      or not public.app_can_operate_record(caller,proposed)
      or (prior.id is not null and not public.app_can_operate_record(caller,prior))
      or (caller.role='vendor' and (prior.kind is distinct from 'ticket' or proposed.kind<>'ticket')) then
      raise exception 'ACCESS: You no longer have access to change this record.';
    end if;
  end if;
  return public.app_save_record(p_actor,p_row,p_resources,p_quantity,p_credit,p_event);
end
$$;
revoke all on function public.app_write_record(uuid,jsonb,uuid[],integer,uuid,jsonb,text,uuid) from public,anon,authenticated;
grant execute on function public.app_write_record(uuid,jsonb,uuid[],integer,uuid,jsonb,text,uuid) to service_role;
