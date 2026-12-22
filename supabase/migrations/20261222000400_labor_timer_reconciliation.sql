alter table public.app_maintenance_timers add column location_id uuid references public.app_records(id);
update public.app_maintenance_timers timer set location_id=case
    when timer.cost_id is not null then (select cost.location_id from public.app_records cost where cost.id=timer.cost_id)
    when work.updated_at<=timer.started_at then work.location_id end
  from public.app_records work where work.id=timer.ticket_id;

-- For previously stranded timers the historical loss of access is unknown.
-- Release their worker slots and record the captured information for manual review.
with stranded as (
  update public.app_maintenance_timers timer set stopped_at=clock_timestamp()
  from public.app_records work,public.app_profiles worker
  where timer.stopped_at is null and work.id=timer.ticket_id and worker.id=timer.worker_id
    and (not public.app_can_operate_record(worker,work) or work.updated_at>timer.started_at)
  returning timer.*,worker.name as worker_name
)
insert into public.app_events(record_id,type,detail)
  select ticket_id,'labor_recovery_needed',jsonb_build_object('timer',id,'worker',worker_id,'worker_name',worker_name,
    'started_at',started_at,'rate',rate,'message','The original property or access boundary of this earlier timer could not be verified. Review its captured time before posting any cost.')
  from stranded;

-- Every caller holds the work order lock. The timer row additionally serializes
-- retries, and the cost and audit event are committed together with settlement.
create function public.app_settle_maintenance_timer(p_timer uuid,p_work public.app_records,p_finish timestamptz,p_automatic boolean)
returns public.app_maintenance_timers language plpgsql set search_path='' as $$
declare timer public.app_maintenance_timers; cost public.app_records; amount numeric; finish timestamptz; actor uuid;
begin
  select * into timer from public.app_maintenance_timers where id=p_timer and ticket_id=p_work.id for update;
  if timer.id is null then raise exception 'SCHEDULE: Start a timer before stopping it.'; end if;
  if timer.stopped_at is not null then return timer; end if;
  if timer.location_id is distinct from p_work.location_id then
    raise exception 'RELATION: Review the recorded timer property before posting its cost.';
  end if;
  finish:=greatest(p_finish,timer.started_at+interval '1 microsecond');
  amount:=round(greatest(extract(epoch from (p_finish-timer.started_at)),0)*timer.rate/3600);
  if amount>99999999 then
    update public.app_maintenance_timers set stopped_at=finish where id=timer.id returning * into timer;
    insert into public.app_events(record_id,type,detail)
      values(p_work.id,'labor_recovery_needed',jsonb_build_object('timer',timer.id,'worker',timer.worker_id,
        'worker_name',(select name from public.app_profiles where id=timer.worker_id),
        'started_at',timer.started_at,'rate',timer.rate,'stopped_at',finish,
        'message','Captured labor exceeds the supported cost amount. Review the time and rate before posting a cost.'));
    return timer;
  end if;
  actor:=case when p_automatic then null else timer.worker_id end;
  cost:=public.app_save_record(actor,jsonb_build_object(
    'id',gen_random_uuid(),'kind','work_cost','title',left(p_work.title||' · Labor',180),'status','posted',
    'location_id',timer.location_id,'parent_id',p_work.id,'assignee_id',timer.worker_id,'starts_at',timer.started_at,'ends_at',finish,
    'amount_cents',amount,'data',jsonb_build_object('ticket',p_work.id,'location',timer.location_id,'assignee',timer.worker_id,
      'cost_type','Labor','starts_at',timer.started_at,'ends_at',finish,'rate',timer.rate,'amount',amount)
  ),p_event=>jsonb_build_object('origin','work_timer','timer',timer.id));
  update public.app_maintenance_timers set stopped_at=finish,cost_id=cost.id where id=timer.id returning * into timer;
  insert into public.app_events(record_id,actor_id,type,detail)
    values(p_work.id,actor,case when p_automatic then 'labor_auto_settled' else 'labor_stopped' end,
      jsonb_build_object('timer',timer.id,'worker',timer.worker_id,'cost',cost.id,'amount',amount,
        'message',case when p_automatic then 'Labor was settled when access changed. Review the posted cost.' end));
  return timer;
end
$$;

create or replace function public.app_maintenance_clock(p_actor uuid,p_ticket uuid,p_key uuid,p_action text)
returns jsonb language plpgsql set search_path='' as $$
declare item public.app_records; me public.app_profiles; timer public.app_maintenance_timers;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_actor::text,58));
  select * into me from public.app_profiles where id=p_actor and active for share;
  select * into item from public.app_records where id=p_ticket and kind='ticket' for update;
  if not public.app_can_operate_record(me,item) then raise exception 'SCHEDULE: The timer is not available.'; end if;
  select * into timer from public.app_maintenance_timers where id=p_key and ticket_id=p_ticket and worker_id=p_actor for update;
  if p_action='start' then
    if timer.id is not null then return to_jsonb(timer); end if;
    if item.status in ('cancelled','completed','closed') then raise exception 'SCHEDULE: This work order is closed.'; end if;
    if exists(select 1 from public.app_maintenance_timers where worker_id=p_actor and stopped_at is null) then
      raise exception 'SCHEDULE: Stop your current timer before starting another.';
    end if;
    insert into public.app_maintenance_timers(id,ticket_id,worker_id,started_at,rate,location_id)
      values(p_key,p_ticket,p_actor,clock_timestamp(),coalesce((select (data->>'labor_rate')::integer from public.app_records where id=item.location_id),0),item.location_id)
      returning * into timer;
    insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'labor_started',jsonb_build_object('timer',timer.id));
  elsif p_action='stop' then
    if timer.id is null then raise exception 'SCHEDULE: Start a timer before stopping it.'; end if;
    timer:=public.app_settle_maintenance_timer(p_key,item,clock_timestamp(),false);
  else raise exception 'SCHEDULE: Choose a timer action.'; end if;
  return to_jsonb(timer);
end
$$;

-- A property transfer cannot move active labor or posted costs into another
-- property's account. Retain the original work and costs for reconciliation.
create function public.app_guard_active_timer_property()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.kind='ticket' and old.location_id is distinct from new.location_id and exists(
    select 1 from public.app_maintenance_timers where ticket_id=new.id and stopped_at is null
  ) then raise exception 'RELATION: Resolve active labor before moving this work order to another property.'; end if;
  return new;
end
$$;
create trigger app_guard_active_timer_property before update of location_id on public.app_records
  for each row execute function public.app_guard_active_timer_property();

create function public.app_settle_unassigned_timers()
returns trigger language plpgsql set search_path='' as $$
declare timer_id uuid; boundary timestamptz:=clock_timestamp();
begin
  if new.kind<>'ticket' or (old.assignee_id is not distinct from new.assignee_id
    and old.data->'helper_ids' is not distinct from new.data->'helper_ids'
    and old.location_id is not distinct from new.location_id) then return new; end if;
  for timer_id in select timer.id from public.app_maintenance_timers timer join public.app_profiles worker on worker.id=timer.worker_id
    where timer.ticket_id=new.id and timer.stopped_at is null and not public.app_can_operate_record(worker,new)
    order by timer.id loop
    perform public.app_settle_maintenance_timer(timer_id,new,boundary,true);
  end loop;
  return new;
end
$$;
create trigger app_settle_unassigned_timers after update of assignee_id,location_id,data on public.app_records
  for each row execute function public.app_settle_unassigned_timers();

create function public.app_settle_ineligible_worker()
returns trigger language plpgsql set search_path='' as $$
declare item public.app_records; timer_id uuid;
begin
  if old.active is not distinct from new.active and old.role is not distinct from new.role
    and old.location_id is not distinct from new.location_id then return new; end if;
  select work.* into item from public.app_records work join public.app_maintenance_timers timer on timer.ticket_id=work.id
    where timer.worker_id=new.id and timer.stopped_at is null for update of work;
  if item.id is not null and not public.app_can_operate_record(new,item) then
    select id into timer_id from public.app_maintenance_timers where ticket_id=item.id and worker_id=new.id and stopped_at is null;
    if timer_id is not null then perform public.app_settle_maintenance_timer(timer_id,item,clock_timestamp(),true); end if;
  end if;
  return new;
end
$$;
create trigger app_settle_ineligible_worker after update of active,role,location_id on public.app_profiles
  for each row execute function public.app_settle_ineligible_worker();

revoke all on function public.app_settle_maintenance_timer(uuid,public.app_records,timestamptz,boolean),
  public.app_guard_active_timer_property(),public.app_settle_unassigned_timers(),public.app_settle_ineligible_worker()
  from public,anon,authenticated;
grant execute on function public.app_settle_maintenance_timer(uuid,public.app_records,timestamptz,boolean) to service_role;
