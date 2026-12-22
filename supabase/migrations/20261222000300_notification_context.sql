alter table public.app_messages
  add column context_customer_id uuid,
  add column context_location_id uuid,
  add column context_address text,
  add column context_invalidated_at timestamptz,
  add column context_requires_contact boolean not null default false,
  add column delivery_authorized_attempt integer;

-- Old ordinary notifications have no reliable enqueue-time recipient context.
update public.app_messages set status='suppressed',leased_at=null
  where status in ('queued','retry','sending') and assignment_profile is null
    and coalesce(dedup_key,'') not like 'alert:%';

create function public.app_find_intake(p_key uuid,p_bucket text,p_hash text)
returns public.app_records language plpgsql set search_path='' as $$
declare target uuid;
begin
  select record_id into target from public.app_intake where id=p_key and bucket=p_bucket;
  if target is null then return null; end if;
  return public.app_resolve_portal(p_hash,target);
end
$$;

create function public.app_enqueue_customer_message(p_record uuid,p_version integer,p_customer uuid,p_location uuid,
  p_address text,p_message jsonb,p_hash text,p_expires timestamptz,p_actor uuid default null,p_receipt text default null)
returns boolean language plpgsql set search_path='' as $$
declare item public.app_records; contact public.app_records; caller public.app_profiles; require_contact boolean;
  destination text:=p_message->>'recipient'; channel text:=p_message->>'channel';
begin
  if p_actor is not null then select * into caller from public.app_profiles where id=p_actor for share; end if;
  select * into item from public.app_records where id=p_record for update;
  if item.id is null or item.version is distinct from p_version or item.customer_id is distinct from p_customer
    or item.location_id is distinct from p_location then
    raise exception 'STALE: The record changed. Refresh before sending a message.';
  end if;
  perform public.app_lock_property_contacts(item.location_id,item.customer_id);
  if p_actor is not null and (caller.role not in ('owner','manager','staff') or not public.app_can_operate_record(caller,item)) then
    raise exception 'ACCESS: You do not have access to message this record.';
  end if;
  if not public.app_valid_maintenance_context(item) then
    raise exception 'RELATION: Review the linked property and tenant before sending.';
  end if;
  require_contact:=coalesce(caller.role in ('manager','staff') and caller.location_id is not null,false)
    or ((p_message->>'expected_visit') is not null and exists(
      select 1 from public.app_maintenance_preferences where record_id=item.id and context_valid and requires_property_contact));
  if require_contact and not coalesce(item.customer_id=any(public.app_property_contact_ids(item.location_id,array[item.customer_id])),false) then
    raise exception 'ACCESS: Review the tenant association with an installation manager.';
  end if;
  if p_receipt is not null then perform public.app_resolve_portal(p_receipt,item.id,item.version); end if;
  select * into contact from public.app_records where id=item.customer_id and kind='customer' and status='active' for share;
  if contact.id is null or p_address is distinct from (case when channel='email' then contact.data->>'email' else contact.data->>'phone' end)
    or channel='email' and destination is distinct from p_address then
    raise exception 'STALE: The contact changed. Refresh before sending a message.';
  end if;
  if channel='sms' and (contact.data->>'sms_consent' is distinct from 'true'
    or exists(select 1 from public.app_sms_opt_out where phone=destination and active)) then
    raise exception 'RELATION: The contact does not currently consent to texts.';
  end if;
  insert into public.app_messages(record_id,channel,recipient,subject,body,due_at,dedup_key,expected_visit,expected_visit_at,
    context_customer_id,context_location_id,context_address,context_requires_contact)
  values(item.id,channel,destination,p_message->>'subject',p_message->>'body',(p_message->>'due_at')::timestamptz,
    p_message->>'dedup_key',(p_message->>'expected_visit')::uuid,(p_message->>'expected_visit_at')::timestamptz,
    contact.id,item.location_id,p_address,require_contact)
  on conflict(dedup_key) do nothing;
  if not found then return false; end if;
  if p_hash is not null then perform public.app_issue_portal(item.id,item.version,p_hash,p_expires,null,require_contact); end if;
  return true;
end
$$;

create index app_messages_customer_context on public.app_messages(context_customer_id) where context_customer_id is not null;
create index app_messages_assignee_context on public.app_messages(assignment_profile) where assignment_profile is not null;

create function public.app_invalidate_record_notices()
returns trigger language plpgsql set search_path='' as $$
begin
  if old.customer_id is distinct from new.customer_id or old.location_id is distinct from new.location_id then
    update public.app_messages set context_invalidated_at=clock_timestamp(),
      status=case when status='unconfirmed' or status='sending' and delivery_authorized_attempt=attempts then status else 'suppressed' end
      where record_id=new.id and status in ('queued','retry','sending','unconfirmed') and context_customer_id is not null;
  end if;
  if new.kind='customer' and (old.data->>'email' is distinct from new.data->>'email'
    or old.data->>'phone' is distinct from new.data->>'phone' or old.status is distinct from new.status
    or old.location_id is distinct from new.location_id) then
    update public.app_messages set context_invalidated_at=clock_timestamp(),
      status=case when status='unconfirmed' or status='sending' and delivery_authorized_attempt=attempts then status else 'suppressed' end
      where context_customer_id=new.id and status in ('queued','retry','sending','unconfirmed');
  end if;
  if new.kind='ticket' and (old.assignee_id is distinct from new.assignee_id or old.data->'helper_ids' is distinct from new.data->'helper_ids'
    or old.location_id is distinct from new.location_id) then
    update public.app_messages job set context_invalidated_at=clock_timestamp(),
      status=case when job.status='unconfirmed' or job.status='sending' and job.delivery_authorized_attempt=job.attempts then job.status else 'suppressed' end
      where job.record_id=new.id and job.assignment_profile is not null and job.status in ('queued','retry','sending','unconfirmed')
      and (old.location_id is distinct from new.location_id or not coalesce(job.assignment_profile=new.assignee_id
        or new.data->'helper_ids' ? job.assignment_profile::text,false));
  end if;
  return new;
end
$$;
create trigger app_invalidate_record_notices after update of customer_id,location_id,assignee_id,data,status on public.app_records
  for each row execute function public.app_invalidate_record_notices();

create function public.app_invalidate_profile_notices()
returns trigger language plpgsql set search_path='' as $$
begin
  if old.active is distinct from new.active or old.role is distinct from new.role or old.location_id is distinct from new.location_id then
    update public.app_messages set context_invalidated_at=clock_timestamp(),
      status=case when status='unconfirmed' or status='sending' and delivery_authorized_attempt=attempts then status else 'suppressed' end
      where assignment_profile=new.id and status in ('queued','retry','sending','unconfirmed');
  end if;
  return new;
end
$$;
create trigger app_invalidate_profile_notices after update of active,role,location_id on public.app_profiles
  for each row execute function public.app_invalidate_profile_notices();

-- If the last trusted unit/occupancy association disappears, expire dependent
-- grants and invalidate previously queued notices even if a relationship is later restored.
create function public.app_revoke_lost_contact_context()
returns trigger language plpgsql set search_path='' as $$
declare prior public.app_records; proposed public.app_records;
begin
  if tg_op<>'INSERT' then prior:=old; end if;
  if tg_op<>'DELETE' then proposed:=new; end if;
  if coalesce(proposed.kind,prior.kind) not in ('unit','occupancy') then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  if tg_op='UPDATE' and prior.customer_id is not distinct from proposed.customer_id
    and prior.location_id is not distinct from proposed.location_id and prior.parent_id is not distinct from proposed.parent_id
    and (prior.kind='unit' or (prior.status='archived')=(proposed.status='archived')) then return new; end if;
  perform public.app_lock_property_contacts(prior.location_id,prior.customer_id,proposed.location_id,proposed.customer_id);
  if prior.customer_id is not null and prior.location_id is not null
    and not prior.customer_id=any(public.app_property_contact_ids(prior.location_id,array[prior.customer_id])) then
    update public.app_portal_links link set expires_at=least(link.expires_at,clock_timestamp())
      from public.app_records item where item.id=link.record_id and item.customer_id=prior.customer_id
      and item.location_id=prior.location_id and (link.requires_property_contact or not public.app_valid_maintenance_context(item))
      and link.bound and link.expires_at>clock_timestamp();
    update public.app_maintenance_preferences preference set context_valid=false
      from public.app_records item where item.id=preference.record_id and item.customer_id=prior.customer_id
      and item.location_id=prior.location_id and (preference.requires_property_contact or not public.app_valid_maintenance_context(item));
    update public.app_messages job set context_invalidated_at=clock_timestamp(),
      status=case when job.status='unconfirmed' or job.status='sending' and job.delivery_authorized_attempt=job.attempts then job.status else 'suppressed' end
      from public.app_records item where item.id=job.record_id and item.customer_id=prior.customer_id
      and item.location_id=prior.location_id and (job.context_requires_contact or not public.app_valid_maintenance_context(item))
      and job.context_location_id=prior.location_id
      and (job.context_customer_id=prior.customer_id or job.dedup_key like 'alert:%')
      and job.status in ('queued','retry','sending','unconfirmed');
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end
$$;
revoke all on function public.app_revoke_lost_contact_context() from public,anon,authenticated;
create trigger app_revoke_lost_contact_context after insert or update or delete on public.app_records
  for each row execute function public.app_revoke_lost_contact_context();

create or replace function public.app_notify_maintenance_assignment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  recipient record;
  assignment_version integer;
  prior jsonb := '[]';
begin
  if new.kind <> 'ticket' or new.status in ('completed','closed','cancelled') then return new; end if;
  if tg_op='UPDATE' then
    prior:=coalesce(old.data->'helper_ids','[]'::jsonb)||jsonb_build_array(old.assignee_id);
  end if;
  assignment_version:=(new.data->>'assignment_version')::integer;
  for recipient in
    select p.id,u.email from auth.users u join public.app_profiles p on p.id=u.id
    where p.active and p.role<>'customer' and u.email is not null and
      (p.id=new.assignee_id or coalesce(new.data->'helper_ids','[]'::jsonb) ? p.id::text) and not (prior ? p.id::text)
  loop
    insert into public.app_messages(record_id,channel,recipient,subject,body,dedup_key,assignment_version,assignment_profile,context_location_id)
    values(new.id,'email',recipient.email,'Maintenance work order assigned',
      'You have been assigned '||new.title||'. Sign in to view the work.',
      'assignment:'||new.id::text||':'||assignment_version::text||':'||recipient.id::text,assignment_version,recipient.id,new.location_id)
    on conflict(dedup_key) do nothing;
    if found then
      insert into public.app_events(record_id,type,detail)
        values(new.id,'assignment_notice_queued',jsonb_build_object('assignee',recipient.id));
    end if;
  end loop;
  return new;
end;
$$;

-- The outbox authorizes each leased attempt against current identity before provider submission.
create function public.app_authorize_message(p_job uuid,p_attempts integer,p_reserve_sms boolean default false,p_note text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare job public.app_messages; item public.app_records; contact public.app_records; assigned public.app_profiles;
  visit public.app_records; property public.app_records; lead_hours integer;
begin
  select * into job from public.app_messages where id=p_job and status='sending' and attempts=p_attempts and context_invalidated_at is null;
  if job.id is null then return false; end if;
  if job.assignment_profile is not null then
    select * into assigned from public.app_profiles where id=job.assignment_profile for share;
  end if;
  if job.expected_visit is not null then
    select * into visit from public.app_records where id=job.expected_visit for share;
  end if;
  select * into item from public.app_records where id=job.record_id for share;
  if item.id is null then return false; end if;
  if job.assignment_profile is null then perform public.app_lock_property_contacts(item.location_id,item.customer_id); end if;
  if job.assignment_profile is null and not public.app_valid_maintenance_context(item) then return false; end if;
  if job.context_requires_contact and not coalesce(item.customer_id=any(public.app_property_contact_ids(item.location_id,array[item.customer_id])),false) then
    return false;
  end if;
  if job.expected_visit is not null or job.expected_visit_at is not null then
    if visit.id is null or job.expected_visit_at is null or visit.kind<>'ticket' or visit.status<>'scheduled'
      or visit.starts_at is distinct from job.expected_visit_at or visit.starts_at<=clock_timestamp()
      or nullif(visit.data->>'preventive','') is null
      or (visit.id<>item.id and not public.app_work_matches_request(item,visit))
      or not public.app_valid_maintenance_context(visit) then return false; end if;
    select * into property from public.app_records where id=visit.location_id and kind='location' for share;
    lead_hours:=coalesce((property.data->>'preventive_reminder_hours')::integer,0);
    if lead_hours<=0 or visit.starts_at>clock_timestamp()+make_interval(hours=>lead_hours) then return false; end if;
    perform record_id from public.app_maintenance_preferences where record_id=item.id and context_valid and reminders for share;
    if not found then return false; end if;
  end if;
  if job.assignment_profile is not null then
    if not coalesce(assigned.active and assigned.role<>'customer'
      and (assigned.location_id is null or assigned.location_id=item.location_id)
      and item.status not in ('completed','closed','cancelled')
      and (assigned.id=item.assignee_id or item.data->'helper_ids' ? assigned.id::text)
      and exists(select 1 from auth.users where id=assigned.id and email=job.recipient),false) then return false; end if;
  elsif job.dedup_key like 'alert:%' then
    select * into contact from public.app_records where id=item.location_id and kind='location' for share;
    if contact.id is null or job.context_location_id is not null and item.location_id is distinct from job.context_location_id
      or (job.recipient is distinct from contact.data->>'email' and job.recipient is distinct from contact.data->>'after_hours_email')
    then return false; end if;
  else
    if job.context_customer_id is null or job.context_customer_id is distinct from item.customer_id
      or job.context_location_id is distinct from item.location_id then return false; end if;
    select * into contact from public.app_records where id=item.customer_id and kind='customer' and status='active' for share;
    if contact.id is null or job.context_address is distinct from (case when job.channel='email' then contact.data->>'email' else contact.data->>'phone' end)
      or job.channel='email' and job.recipient is distinct from job.context_address
      or job.channel='sms' and (contact.data->>'sms_consent' is distinct from 'true'
        or exists(select 1 from public.app_sms_opt_out where phone=job.recipient and active)) then return false; end if;
  end if;
  update public.app_messages set delivery_authorized_attempt=p_attempts,
    status=case when p_reserve_sms and job.channel='sms' then 'unconfirmed' else status end,
    leased_at=case when p_reserve_sms and job.channel='sms' then null else leased_at end,
    last_error=case when p_reserve_sms and job.channel='sms' then p_note else last_error end
    where id=p_job and status='sending' and attempts=p_attempts and context_invalidated_at is null
      and delivery_authorized_attempt is distinct from p_attempts;
  return found;
end
$$;

revoke all on function public.app_find_intake(uuid,text,text),
  public.app_enqueue_customer_message(uuid,integer,uuid,uuid,text,jsonb,text,timestamptz,uuid,text),
  public.app_authorize_message(uuid,integer,boolean,text),public.app_invalidate_record_notices(),public.app_invalidate_profile_notices() from public,anon,authenticated;
grant execute on function public.app_find_intake(uuid,text,text),
  public.app_enqueue_customer_message(uuid,integer,uuid,uuid,text,jsonb,text,timestamptz,uuid,text),
  public.app_authorize_message(uuid,integer,boolean,text) to service_role;
