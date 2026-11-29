create table public.app_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  role text not null check (role in ('owner','manager','staff','vendor','customer')),
  location_id uuid,
  customer_id uuid,
  active boolean not null default true
);

create table public.app_records (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind ~ '^[a-z][a-z_]{1,39}$'),
  title text not null check (length(title) between 1 and 180),
  status text not null check (status ~ '^[a-z][a-z_]{1,39}$'),
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 32000),
  customer_id uuid references public.app_records(id),
  location_id uuid references public.app_records(id),
  parent_id uuid references public.app_records(id),
  assignee_id uuid references public.app_profiles(id),
  starts_at timestamptz,
  ends_at timestamptz,
  hold_until timestamptz,
  amount_cents integer not null default 0 check (amount_cents >= 0),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at is null or starts_at is not null and ends_at > starts_at)
);
alter table public.app_profiles add foreign key (location_id) references public.app_records(id);
alter table public.app_profiles add foreign key (customer_id) references public.app_records(id);
create index app_records_kind on public.app_records(kind, starts_at, created_at desc);
create index app_records_customer on public.app_records(customer_id);
create index app_records_parent on public.app_records(parent_id);
create index app_records_assignee on public.app_records(assignee_id);

create table public.app_events (
  id bigint generated always as identity primary key,
  record_id uuid not null references public.app_records(id) on delete cascade,
  actor_id uuid references public.app_profiles(id) on delete set null,
  type text not null,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index app_events_recent on public.app_events(record_id, created_at desc);

create table public.app_allocations (
  record_id uuid references public.app_records(id) on delete cascade,
  resource_id uuid references public.app_records(id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  quantity integer not null check (quantity > 0),
  expires_at timestamptz,
  primary key (record_id, resource_id),
  check (record_id <> resource_id and ends_at > starts_at)
);
create index app_allocations_lookup on public.app_allocations(resource_id, starts_at, ends_at);

create table public.app_credit_uses (
  enrollment_id uuid primary key references public.app_records(id) on delete cascade,
  pass_id uuid not null references public.app_records(id),
  cycle integer not null default 0 check (cycle >= 0)
);
create index app_credit_uses_pass on public.app_credit_uses(pass_id,cycle);

create table public.app_portal_links (
  token_hash text primary key,
  record_id uuid not null references public.app_records(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table public.app_intake (
  id uuid primary key,
  bucket text not null,
  record_id uuid not null references public.app_records(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index app_intake_bucket on public.app_intake(bucket, created_at);

create table public.app_files (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id) on delete cascade,
  path text not null unique,
  filename text not null,
  procedure_step text,
  mime text not null,
  created_at timestamptz not null default now()
);

create table public.app_payments (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id),
  purpose text not null check (purpose in ('deposit','balance','invoice','booking','membership','class')),
  amount integer not null check (amount > 0),
  currency text not null check (currency = 'usd'),
  status text not null default 'open' check (status in ('open','paid','void','issue','refunded')),
  target_status text,
  period text check (period in ('month','year')),
  provider_checkout text unique,
  provider_intent text,
  provider_subscription text,
  checkout_url text,
  refunded integer not null default 0 check (refunded >= 0 and refunded <= amount),
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index app_payments_open on public.app_payments(record_id, purpose) where status = 'open';
create index app_payments_record on public.app_payments(record_id, created_at desc);
create index app_payments_intent on public.app_payments(provider_intent);

create table public.app_provider_events (
  provider text not null,
  id text not null,
  category text not null,
  created_at timestamptz not null default now(),
  primary key (provider,id)
);

create table public.app_messages (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id),
  channel text not null check (channel in ('email','sms')),
  recipient text not null,
  subject text not null,
  body text not null check (length(body) between 1 and 4000),
  status text not null default 'queued' check (status in ('queued','sending','unconfirmed','sent','delivered','retry','failed','suppressed','simulated','received')),
  due_at timestamptz not null default now(),
  leased_at timestamptz,
  provider_id text,
  last_error text,
  dedup_key text unique,
  assignment_version integer,
  expected_visit uuid references public.app_records(id) on delete set null,
  expected_visit_at timestamptz,
  assignment_profile uuid references public.app_profiles(id),
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);
create index app_messages_due on public.app_messages(status,due_at);
create index app_messages_recent on public.app_messages(record_id, created_at desc);
create index app_messages_provider on public.app_messages(provider_id);
create table public.app_sms_opt_out (
  phone text primary key,
  recorded_at timestamptz not null default now()
);

alter table public.app_profiles enable row level security;
alter table public.app_records enable row level security;
alter table public.app_events enable row level security;
alter table public.app_allocations enable row level security;
alter table public.app_credit_uses enable row level security;
alter table public.app_portal_links enable row level security;
alter table public.app_intake enable row level security;
alter table public.app_files enable row level security;
alter table public.app_payments enable row level security;
alter table public.app_provider_events enable row level security;
alter table public.app_messages enable row level security;
alter table public.app_sms_opt_out enable row level security;

revoke all on public.app_profiles, public.app_records, public.app_events, public.app_allocations,
  public.app_credit_uses, public.app_portal_links, public.app_intake, public.app_files, public.app_payments,
  public.app_provider_events, public.app_messages, public.app_sms_opt_out from anon, authenticated;
grant select on public.app_profiles, public.app_records to authenticated;
grant all on public.app_profiles, public.app_records, public.app_events, public.app_allocations,
  public.app_credit_uses, public.app_portal_links, public.app_intake, public.app_files, public.app_payments,
  public.app_provider_events, public.app_messages, public.app_sms_opt_out to service_role;
grant usage, select on sequence public.app_events_id_seq to service_role;
create policy own_profile on public.app_profiles for select to authenticated using (id = (select auth.uid()));
-- Visitors and vendors use filtered server views so internal JSON fields remain private.
create policy staff_records on public.app_records for select to authenticated using (exists (
  select 1 from public.app_profiles p where p.id = (select auth.uid()) and p.active and (
    p.role in ('owner','manager') or p.role = 'staff' and
    (p.location_id is null or p.location_id = app_records.location_id)
  )
));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('app-files', 'app-files', false, 5242880, array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do nothing;

create function public.app_save_record(p_actor uuid, p_row jsonb, p_resources uuid[] default '{}',
  p_quantity integer default 1, p_credit uuid default null, p_event jsonb default '{}')
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  saved public.app_records;
  previous public.app_records;
  rid uuid := (p_row->>'id')::uuid;
  res public.app_records;
  pass public.app_records;
  begin_at timestamptz := (p_row->>'starts_at')::timestamptz;
  finish_at timestamptz := (p_row->>'ends_at')::timestamptz;
  hold timestamptz := (p_row->>'hold_until')::timestamptz;
  cap integer;
  pass_cycle integer;
  signoff_actor public.app_profiles;
  closeout_required boolean;
  closing_with_signoff boolean := false;
begin
  if p_row->>'kind'='occupancy' and p_row->>'status'<>'archived' then
    perform id from public.app_records where id=(p_row->>'parent_id')::uuid and kind='unit' for update;
    if not found or exists (
      select 1 from public.app_records active where active.kind='occupancy' and active.status<>'archived'
      and active.id<>rid and active.parent_id=(p_row->>'parent_id')::uuid
      and daterange((active.data->>'move_in')::date,(active.data->>'move_out')::date,'[)') &&
          daterange((p_row->'data'->>'move_in')::date,(p_row->'data'->>'move_out')::date,'[)')
    ) then raise exception 'SCHEDULE: This unit already has an occupancy for part of these dates.';end if;
  end if;
  select * into previous from public.app_records where id = rid for update;
  if previous.id is not null then
    if previous.kind <> p_row->>'kind' or previous.version <> coalesce((p_row->>'version')::integer,0) then
      raise exception 'STALE: This record changed. Refresh it before saving.';
    end if;
    if previous.hold_until is not null and previous.hold_until <= now()
      and cardinality(p_resources) > 0 and p_row->>'status' in ('confirmed','reserved','checked_in') then
      raise exception 'HOLD_EXPIRED: The hold expired. Create a new hold before confirming.';
    end if;
  elsif coalesce((p_row->>'version')::integer,0) <> 0 then
    raise exception 'STALE: This record is no longer available.';
  end if;

  if p_row->>'kind'='ticket' then
    perform id from public.app_records where kind='location' and
      id in (previous.location_id,(p_row->>'location_id')::uuid) order by id for share;
    closeout_required:=coalesce(previous.data->>'closeout_required'='true',false) or exists(
      select 1 from public.app_records property where property.kind='location'
      and property.id in (previous.location_id,(p_row->>'location_id')::uuid)
      and property.data->>'require_closeout_signoff'='true');
    p_row:=jsonb_set(p_row,'{data}',p_row->'data'||jsonb_build_object('closeout_required',closeout_required));
    if (p_row->>'status')='closed' and previous.status is distinct from 'closed' then
      closing_with_signoff:=coalesce(p_event->>'origin'='signed_work_closeout',false);
      if closeout_required and not closing_with_signoff then raise exception 'SIGNOFF: Review this work order and sign off before closing it.'; end if;
      if closing_with_signoff then
        select * into signoff_actor from public.app_profiles where id=p_actor and active
          and (role in ('owner','manager') or role='staff' and (location_id is null or location_id=previous.location_id));
        if signoff_actor.id is null or previous.status is distinct from 'completed'
          or previous.location_id is distinct from (p_row->>'location_id')::uuid then
          raise exception 'SIGNOFF: Only authorized staff can sign off completed work at this property.';
        end if;
        p_row:=jsonb_set(p_row,'{data}',p_row->'data'||jsonb_build_object(
          'closeout_signed_at',now(),'closeout_signed_name',signoff_actor.name,'closeout_signed_version',previous.version));
      end if;
    end if;
  end if;

  -- Lock the old and new resources in consistent order. Include released resources so a
  -- concurrent booking observes the end of a cancellation after acquiring the lock.
  perform id from public.app_records
    where id = any(p_resources) or id in (select resource_id from public.app_allocations where record_id = rid)
    order by id for update;
  if cardinality(p_resources) > 0 and
     (p_quantity < 1 or begin_at is null or finish_at is null or finish_at <= begin_at) then
    raise exception 'SCHEDULE: Enter a valid time range and quantity.';
  end if;
  for res in select * from public.app_records where id = any(p_resources) loop
    cap := coalesce((res.data->>'capacity')::integer,1);
    if res.id = rid or res.status in ('archived','cancelled','inactive') or
      (res.status = 'closed' and not exists (
        select 1 from public.app_allocations where record_id = rid and resource_id = res.id
          and starts_at = begin_at and ends_at = finish_at and quantity >= p_quantity
      )) then
      raise exception 'SCHEDULE: % is unavailable.', res.title;
    end if;
    if p_quantity > cap or exists (
      with occupied as (
        select greatest(a.starts_at,begin_at) as point, a.ends_at, a.quantity
        from public.app_allocations a
        where a.resource_id = res.id and a.record_id <> rid
          and a.starts_at < finish_at and a.ends_at > begin_at
          and (a.expires_at is null or a.expires_at > now())
      ), points as (
        select begin_at as point union select occupied.point from occupied
      )
      select 1 from points
      where p_quantity + (select coalesce(sum(quantity),0) from occupied
        where occupied.point <= points.point and occupied.ends_at > points.point) > cap
    ) then
      raise exception 'CAPACITY: % has no room for this time and quantity.', res.title;
    end if;
  end loop;
  if (select count(*) from public.app_records where id = any(p_resources)) <> cardinality(p_resources) then
    raise exception 'SCHEDULE: A selected resource could not be found.';
  end if;

  perform id from public.app_records where id = p_credit or id in (
    select pass_id from public.app_credit_uses where enrollment_id = rid
  ) order by id for update;
  if p_credit is not null then
    select * into pass from public.app_records where id = p_credit;
    if pass.kind is distinct from 'pass' or pass.status <> 'active'
      or pass.customer_id is distinct from (p_row->>'customer_id')::uuid or pass.customer_id is null
      or (pass.data->>'expires_on')::date < current_date then
      raise exception 'CREDIT: Select an active pass for this customer.';
    end if;
    select cycle into pass_cycle from public.app_credit_uses where enrollment_id = rid and pass_id = p_credit;
    pass_cycle := coalesce(pass_cycle,(pass.data->>'credit_cycle')::integer,0);
    if not coalesce((pass.data->>'unlimited')::boolean,false) and
      (select count(*) from public.app_credit_uses where pass_id = p_credit and cycle = pass_cycle and enrollment_id <> rid)
        >= coalesce((pass.data->>'credits')::integer,0) then
      raise exception 'CREDIT: This pass has no credits left.';
    end if;
  end if;
  if previous.kind = 'pass' and not coalesce((p_row->'data'->>'unlimited')::boolean,false)
    and (select count(*) from public.app_credit_uses where pass_id = rid and cycle = coalesce((previous.data->>'credit_cycle')::integer,0)) >
      coalesce((p_row->'data'->>'credits')::integer,0) then
    raise exception 'CREDIT: The pass has already used more credits than this new balance allows.';
  end if;
  if previous.id is not null and p_row->'data' ? 'capacity' and exists (
    with active as (
      select a.starts_at, a.ends_at, a.quantity from public.app_allocations a
      where a.resource_id = rid and a.ends_at > now() and (a.expires_at is null or a.expires_at > now())
    )
    select 1 from active origin where (select coalesce(sum(quantity),0) from active
      where starts_at <= greatest(origin.starts_at,now()) and ends_at > greatest(origin.starts_at,now())) >
      (p_row->'data'->>'capacity')::integer
  ) then
    raise exception 'CAPACITY: The new capacity is below existing reservations.';
  end if;
  if previous.id is not null and previous.kind = 'session'
    and (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at)
    and exists (select 1 from public.app_allocations where resource_id = rid and (expires_at is null or expires_at > now())) then
    raise exception 'SCHEDULE: Resolve the existing enrollments before rescheduling this class.';
  end if;
  if previous.id is not null and previous.kind = 'departure'
    and (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at)
    and exists (select 1 from public.app_allocations where resource_id = rid and (expires_at is null or expires_at > now())) then
    raise exception 'SCHEDULE: Resolve the current bookings before changing departure times.';
  end if;

  insert into public.app_records (id,kind,title,status,data,customer_id,location_id,parent_id,assignee_id,
    starts_at,ends_at,hold_until,amount_cents)
  values (rid,p_row->>'kind',p_row->>'title',p_row->>'status',coalesce(p_row->'data','{}'),
    (p_row->>'customer_id')::uuid,(p_row->>'location_id')::uuid,(p_row->>'parent_id')::uuid,
    (p_row->>'assignee_id')::uuid,begin_at,finish_at,hold,coalesce((p_row->>'amount_cents')::integer,0))
  on conflict (id) do update set title = excluded.title, status = excluded.status, data = excluded.data,
    customer_id = excluded.customer_id, location_id = excluded.location_id, parent_id = excluded.parent_id,
    assignee_id = excluded.assignee_id, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
    hold_until = excluded.hold_until, amount_cents = excluded.amount_cents,
    version = app_records.version + 1, updated_at = now()
  returning * into saved;

  delete from public.app_allocations where record_id = rid;
  insert into public.app_allocations(record_id,resource_id,starts_at,ends_at,quantity,expires_at)
    select rid, unnest(p_resources), begin_at, finish_at, p_quantity, hold;
  delete from public.app_credit_uses where enrollment_id = rid;
  if p_credit is not null then
    insert into public.app_credit_uses(enrollment_id, pass_id, cycle) values (rid,p_credit,pass_cycle);
  end if;
  insert into public.app_events(record_id,actor_id,type,detail)
    values (rid,p_actor,case when previous.id is null then 'created'
      when previous.status <> saved.status then 'status_changed' else 'updated' end,
      jsonb_build_object('from',previous.status,'to',saved.status) || coalesce(p_event,'{}'));
  if closing_with_signoff then
    insert into public.app_events(record_id,actor_id,type,detail) values(rid,p_actor,'closeout_signed',
      jsonb_build_object('signer',signoff_actor.name,'approved_version',previous.version,'resolution',previous.data->>'resolution',
        'attachment_ids',(select coalesce(jsonb_agg(id order by created_at,id),'[]'::jsonb)
          from public.app_files where record_id=rid)));
  end if;
  return saved;
end
$$;

create function public.app_create_intake(p_key uuid,p_bucket text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz)
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  found_record public.app_records;
  contact public.app_records;
  saved public.app_records;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_bucket,42));
  select r.* into found_record from public.app_records r join public.app_intake i on r.id = i.record_id
    where i.id = p_key and i.bucket = p_bucket;
  if found_record.id is not null then return found_record; end if;
  if (select count(*) from public.app_intake where bucket = p_bucket and created_at > now() - interval '15 min') >= 12 then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  if p_contact->>'email' is not null then
    select * into contact from public.app_records where kind = 'customer'
      and lower(data->>'email') = lower(p_contact->>'email') order by created_at limit 1;
  end if;
  if contact.id is null and p_contact->>'name' is not null then
    insert into public.app_records(kind,title,status,data) values
      ('customer',p_contact->>'name','active',p_contact - 'name') returning * into contact;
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

create function public.app_begin_payment(p_record uuid,p_version integer,p_purpose text,p_amount integer,
  p_period text,p_target text) returns public.app_payments
language plpgsql set search_path = public, pg_catalog as $$
declare
  row_data public.app_records;
  result public.app_payments;
begin
  select * into row_data from public.app_records where id = p_record for update;
  if row_data.id is null or row_data.version <> p_version or row_data.status in ('cancelled','archived','refunded','void','declined','ended')
    or row_data.hold_until <= now() then
    raise exception 'PAYMENT: The record changed or its hold expired. Refresh it before collecting payment.';
  end if;
  select * into result from public.app_payments
    where record_id = p_record and purpose = p_purpose and status = 'open' for update;
  if result.id is not null then
    if result.amount <> p_amount then
      raise exception 'PAYMENT: A checkout for an earlier amount is still open. Resolve it before charging again.';
    end if;
    return result;
  end if;
  if exists (select 1 from public.app_payments where record_id = p_record and purpose = p_purpose and status in ('paid','issue')) then
    raise exception 'PAYMENT: This charge has already been collected or needs reconciliation.';
  end if;
  insert into public.app_payments (record_id,purpose,amount,currency,period,target_status)
    values (p_record,p_purpose,p_amount,'usd',p_period,p_target) returning * into result;
  return result;
end
$$;

create function public.app_apply_payment(p_event_id text,p_payment uuid,p_category text,p_amount integer,
  p_currency text,p_checkout text,p_intent text,p_subscription text,p_occurred_at bigint default 0)
returns text language plpgsql set search_path = public, pg_catalog as $$
declare
  pay public.app_payments;
  item public.app_records;
  state text;
  paid_total integer;
begin
  insert into public.app_provider_events(provider,id,category) values ('stripe',p_event_id,p_category)
    on conflict do nothing;
  if not found then return 'duplicate'; end if;
  select * into pay from public.app_payments where id = p_payment;
  if pay.id is null then return 'unlinked'; end if;
  -- Payment creation follows the same record-then-payment lock order.
  select * into item from public.app_records where id = pay.record_id for update;
  select * into pay from public.app_payments where id = p_payment for update;
  if p_category = 'refund' then
    if pay.paid_at is null or p_amount < pay.refunded or p_amount > pay.amount then return 'unmatched'; end if;
    update public.app_payments set refunded = p_amount,
      status = case when p_amount = amount then 'refunded' else status end where id = pay.id;
    select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
      where record_id = item.id and status in ('paid','refunded');
    update public.app_records set data = data || jsonb_build_object('paid_cents',paid_total,
      'payment_status',case when paid_total = 0 then 'refunded' else 'partial' end),
      version=version+1,updated_at=now() where id=item.id;
    insert into public.app_events(record_id,type,detail) values
      (item.id,'payment_refunded',jsonb_build_object('amount',p_amount,'payment',pay.id));
    return 'refunded';
  end if;

  if p_category in ('renewal','renewal_failed','subscription_ended') then
    if pay.period is null or pay.provider_subscription is null
      or pay.provider_subscription is distinct from p_subscription then return 'unmatched'; end if;
    state := case when p_category = 'renewal' then 'active'
      when p_category = 'subscription_ended' then 'ended' else 'overdue' end;
    if item.status not in ('cancelled','archived','ended') and
      p_occurred_at >= coalesce((item.data->>'last_billing_timestamp')::bigint,0) then
      update public.app_records set status=case when status = 'paused' and state <> 'ended' then status else state end, data=data ||
        jsonb_build_object('payment_status',case when p_category = 'renewal' then 'paid'
          when p_category = 'subscription_ended' then 'ended' else 'failed' end,
          'credit_cycle',coalesce((data->>'credit_cycle')::integer,0)+case when p_category = 'renewal' then 1 else 0 end,
          'last_billing_amount',p_amount,'last_billing_at',now(),'last_billing_timestamp',p_occurred_at),
        version=version+1,updated_at=now() where id=item.id;
    end if;
    insert into public.app_events (record_id,type,detail)
      values (item.id,p_category,jsonb_build_object('amount',p_amount,'payment',pay.id));
    return state;
  end if;
  if pay.status <> 'open' then return 'already_processed'; end if;
  if pay.provider_checkout is not null and pay.provider_checkout is distinct from p_checkout then return 'unmatched'; end if;
  if p_category = 'expired' then
    update public.app_payments set status='void' where id=pay.id;
    return 'void';
  end if;
  if p_category <> 'paid' then return 'ignored'; end if;
  perform id from public.app_records where id in (
    select resource_id from public.app_allocations where record_id = item.id
  ) order by id for update;
  if p_amount is distinct from pay.amount or p_currency is distinct from pay.currency or
    item.status in ('cancelled','archived','expired','refunded','void','declined','ended') or item.hold_until <= clock_timestamp() then
    update public.app_payments set status='issue',provider_intent=p_intent,
      provider_subscription=p_subscription,paid_at=now() where id=pay.id;
    update public.app_records set data = data || jsonb_build_object('payment_status','needs_review'),
      version=version+1,updated_at=now() where id=item.id;
    insert into public.app_events (record_id,type,detail)
      values (item.id,'payment_needs_review',jsonb_build_object('payment',pay.id,'received',p_amount));
    return 'needs_review';
  end if;
  update public.app_payments set status='paid',provider_intent=p_intent,provider_subscription=p_subscription,
    paid_at=now() where id=pay.id;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id = item.id and status='paid';
  update public.app_records set
    status=coalesce(pay.target_status,status),
    hold_until=case when pay.target_status in ('confirmed','reserved') then null else hold_until end,
    data=data || jsonb_build_object('paid_cents',paid_total,
      'payment_status',case when paid_total >= greatest(item.amount_cents,p_amount) then 'paid' else 'partial' end),
    version=version+1,updated_at=now() where id=item.id;
  if pay.target_status in ('confirmed','reserved') then
    update public.app_allocations set expires_at = null where record_id=item.id;
  end if;
  insert into public.app_events (record_id,type,detail)
    values (item.id,'payment_received',jsonb_build_object('amount',p_amount,'payment',pay.id));
  return 'paid';
end
$$;

create function public.app_claim_messages(p_limit integer default 20) returns setof public.app_messages
language sql set search_path = public, pg_catalog as $$
  update public.app_messages set status='sending', leased_at=now(), attempts=attempts+1
    where id in (select id from public.app_messages where attempts < 5 and due_at <= now() and
      (status in ('queued','retry') or status='sending' and leased_at < now()-interval '10 minutes')
      order by due_at limit least(greatest(p_limit,1),40) for update skip locked)
    returning *
$$;

revoke all on function public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),
  public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz),
  public.app_begin_payment(uuid,integer,text,integer,text,text),
  public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint),
  public.app_claim_messages(integer) from public, anon, authenticated;
grant execute on function public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),
  public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz),
  public.app_begin_payment(uuid,integer,text,integer,text,text),
  public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint),
  public.app_claim_messages(integer) to service_role;

create function public.app_set_ticket_deadline()
returns trigger language plpgsql set search_path = public, pg_catalog as $$
declare
  target_hours integer;
  deadline timestamptz;
  policy_field text;
  requested_at timestamptz;
begin
  if new.kind not in ('request','ticket') then return new; end if;
  if tg_op = 'UPDATE' then
    if old.data ? 'resolution_due_at' and
      (new.location_id, new.data->>'priority', new.data->>'due_on', new.data->>'timezone')
      is not distinct from (old.location_id, old.data->>'priority', old.data->>'due_on', old.data->>'timezone') then
      new.data := new.data || jsonb_build_object('resolution_due_at', old.data->'resolution_due_at');
      return new;
    end if;
  end if;

  if new.data->>'due_on' is not null then
    -- A manual target stays open through the end of that local calendar date.
    deadline := ((new.data->>'due_on')::date + 1)::timestamp at time zone
      coalesce(nullif(new.data->>'timezone', ''), 'UTC');
  elsif new.location_id is not null then
    policy_field := case new.data->>'priority'
      when 'Emergency' then 'emergency_resolution_hours'
      when 'Urgent' then 'urgent_resolution_hours'
      else 'routine_resolution_hours'
    end;
    select case when jsonb_typeof(data->policy_field) = 'number' then (data->>policy_field)::integer end
      into target_hours from public.app_records where id = new.location_id and kind = 'location';
    if target_hours between 1 and 8760 then
      select created_at into requested_at from public.app_records where id=new.parent_id and kind='request';
      deadline := coalesce(requested_at,new.created_at) + make_interval(hours => target_hours);
    end if;
  end if;

  new.data := new.data || jsonb_build_object('resolution_due_at', deadline);
  return new;
end
$$;
revoke all on function public.app_set_ticket_deadline() from public, anon, authenticated;
create trigger app_ticket_deadline
  before insert or update of data, location_id on public.app_records
  for each row execute function public.app_set_ticket_deadline();

create function public.app_track_maintenance_assignment()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.kind <> 'ticket' then return new; end if;
  if tg_op = 'INSERT' or old.assignee_id is distinct from new.assignee_id or old.data->'helper_ids' is distinct from new.data->'helper_ids' then
    new.data := new.data || jsonb_build_object('assignment_version', greatest(new.version,1));
  end if;
  return new;
end;
$$;
create trigger app_track_maintenance_assignment
  before insert or update on public.app_records for each row execute function public.app_track_maintenance_assignment();

create function public.app_notify_maintenance_assignment()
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
    insert into public.app_messages(record_id,channel,recipient,subject,body,dedup_key,assignment_version,assignment_profile)
    values(new.id,'email',recipient.email,'Maintenance work order assigned',
      'You have been assigned '||new.title||'. Sign in to view the work.',
      'assignment:'||new.id::text||':'||assignment_version::text||':'||recipient.id::text,assignment_version,recipient.id)
    on conflict(dedup_key) do nothing;
    if found then
      insert into public.app_events(record_id,type,detail)
        values(new.id,'assignment_notice_queued',jsonb_build_object('assignee',recipient.id));
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.app_notify_maintenance_assignment() from public, anon, authenticated;
create trigger app_notify_maintenance_assignment
  after insert or update on public.app_records for each row execute function public.app_notify_maintenance_assignment();

create function public.app_sync_maintenance_request()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
declare
  request_row public.app_records;
  active_work boolean;
  completed_work boolean;
  new_status text;
begin
  if new.kind<>'ticket' or new.parent_id is null then return new; end if;
  if tg_op='UPDATE' and new.status=old.status then return new; end if;
  select * into request_row from public.app_records where id=new.parent_id and kind='request' for update;
  if request_row.id is null or request_row.status not in ('accepted','resolved') then return new; end if;
  select exists(select 1 from public.app_records where parent_id=request_row.id and kind='ticket'
      and status not in ('completed','closed','cancelled')),
    exists(select 1 from public.app_records where parent_id=request_row.id and kind='ticket' and status in ('completed','closed'))
    into active_work,completed_work;
  new_status:=case when not active_work and completed_work then 'resolved' else 'accepted' end;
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
create trigger app_track_request_progress
  after insert or update of status on public.app_records for each row execute function public.app_sync_maintenance_request();

create function public.app_vendor_work(p_actor uuid)
returns setof public.app_records language sql stable set search_path=public,pg_catalog as $$
  select r.* from public.app_records r
  join public.app_profiles p on p.id=p_actor and p.active and p.role='vendor'
  where (r.assignee_id=p_actor or r.kind='ticket' and r.data->'helper_ids' ? p_actor::text)
    and (p.location_id is null or r.location_id=p.location_id)
  order by r.created_at desc limit 1000
$$;
revoke all on function public.app_vendor_work(uuid) from public,anon,authenticated;
grant execute on function public.app_vendor_work(uuid) to service_role;

create table public.app_maintenance_timers (
  id uuid primary key,
  ticket_id uuid not null references public.app_records(id),
  worker_id uuid not null references public.app_profiles(id),
  started_at timestamptz not null default now(),
  stopped_at timestamptz,
  rate integer not null check(rate>=0),
  cost_id uuid unique references public.app_records(id)
);
create unique index app_maintenance_timer_open on public.app_maintenance_timers(worker_id) where stopped_at is null;
alter table public.app_maintenance_timers enable row level security;
revoke all on public.app_maintenance_timers from anon,authenticated;
grant select,insert,update on public.app_maintenance_timers to service_role;

create function public.app_maintenance_clock(p_actor uuid,p_ticket uuid,p_key uuid,p_action text)
returns jsonb language plpgsql set search_path=public,pg_catalog as $$
declare item public.app_records; me public.app_profiles; timer public.app_maintenance_timers;
  cost public.app_records; amount integer; finish timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_actor::text,58));
  select * into me from public.app_profiles where id=p_actor and active;
  select * into item from public.app_records where id=p_ticket and kind='ticket' for update;
  if me.id is null or item.id is null or not coalesce((
    me.role in ('owner','manager') or
    (me.role='staff' and (me.location_id is null or me.location_id=item.location_id)) or
    (me.role='vendor' and (me.location_id is null or me.location_id=item.location_id) and
      (item.assignee_id=me.id or item.data->'helper_ids' ? me.id::text))
  ),false) then raise exception 'SCHEDULE: The timer is not available.';end if;
  select * into timer from public.app_maintenance_timers where id=p_key and ticket_id=p_ticket and worker_id=p_actor for update;
  if p_action='start' then
    if timer.id is not null then return to_jsonb(timer); end if;
    if item.status in ('cancelled','completed','closed') then raise exception 'SCHEDULE: This work order is closed.';end if;
    if exists(select 1 from public.app_maintenance_timers where worker_id=p_actor and stopped_at is null) then
      raise exception 'SCHEDULE: Stop your current timer before starting another.';
    end if;
    insert into public.app_maintenance_timers(id,ticket_id,worker_id,rate)
      values(p_key,p_ticket,p_actor,coalesce((select (data->>'labor_rate')::integer from public.app_records where id=item.location_id),0))
      returning * into timer;
    insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'labor_started',jsonb_build_object('timer',timer.id));
  elsif p_action='stop' then
    if timer.id is null then raise exception 'SCHEDULE: Start a timer before stopping it.';end if;
    if timer.stopped_at is not null then return to_jsonb(timer); end if;
    finish:=greatest(clock_timestamp(),timer.started_at+interval '1 second');
    amount:=round(extract(epoch from (finish-timer.started_at))*timer.rate/3600)::integer;
    cost:=public.app_save_record(p_actor,jsonb_build_object(
      'id',gen_random_uuid(),'kind','work_cost','title',left(item.title||' · Labor',180),'status','posted',
      'location_id',item.location_id,'parent_id',item.id,'assignee_id',p_actor,'starts_at',timer.started_at,'ends_at',finish,
      'amount_cents',amount,'data',jsonb_build_object('ticket',item.id,'location',item.location_id,'assignee',p_actor,
        'cost_type','Labor','starts_at',timer.started_at,'ends_at',finish,'rate',timer.rate,'amount',amount)
    ),p_event=>jsonb_build_object('origin','work_timer','timer',timer.id));
    update public.app_maintenance_timers set stopped_at=finish,cost_id=cost.id where id=timer.id returning * into timer;
    insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'labor_stopped',
      jsonb_build_object('timer',timer.id,'cost',cost.id,'amount',amount));
  else raise exception 'SCHEDULE: Choose a timer action.';end if;
  return to_jsonb(timer);
end;
$$;
revoke all on function public.app_maintenance_clock(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.app_maintenance_clock(uuid,uuid,uuid,text) to service_role;

create table public.app_maintenance_preferences (
  record_id uuid primary key references public.app_records(id) on delete cascade,
  reminders boolean not null default false,
  rating integer check (rating between 1 and 5),
  feedback text check (length(feedback)<=800)
);
alter table public.app_maintenance_preferences enable row level security;
revoke all on public.app_maintenance_preferences from anon,authenticated;
grant select,insert,update on public.app_maintenance_preferences to service_role;

create unique index app_maintenance_status_labels on public.app_records(location_id,(data->>'target'),(data->>'stage'))
  where kind='maintenance_label' and status='active';

create table public.app_maintenance_rule_runs (
  rule_id uuid not null references public.app_records(id),
  ticket_id uuid not null references public.app_records(id),
  lead_id uuid not null references public.app_profiles(id),
  created_at timestamptz not null default now(),
  primary key(rule_id,ticket_id)
);
alter table public.app_maintenance_rule_runs enable row level security;
revoke all on public.app_maintenance_rule_runs from anon,authenticated;
grant select,insert on public.app_maintenance_rule_runs to service_role;

create function public.app_maintenance_escalation_candidates(p_rule uuid default null)
returns table(rule_id uuid,ticket_id uuid,priority text,lead_id uuid)
language sql stable set search_path=public,pg_catalog as $$
  select rule.id,work.id,work.data->>'priority',rule.assignee_id
  from public.app_records rule join public.app_records work on work.location_id=rule.location_id and work.kind='ticket'
  join public.app_profiles lead on lead.id=rule.assignee_id and lead.active and lead.role<>'customer'
    and (lead.location_id is null or lead.location_id=rule.location_id)
  where rule.kind='routing_rule' and (rule.status='active' or p_rule is not null and rule.status='paused')
    and (p_rule is null or rule.id=p_rule)
    and work.status in ('new','triaged','awaiting_approval','approved','scheduled','in_progress')
    and (rule.data->>'priority'='Any' or work.data->>'priority'=rule.data->>'priority')
    and work.assignee_id is distinct from rule.assignee_id
    and (work.assignee_id is null or rule.data->>'replace_assignee'='true')
    and (work.data->>'resolution_due_at')::timestamptz+make_interval(hours=>coalesce((rule.data->>'grace_hours')::integer,0))<=now()
    and not exists(select 1 from public.app_maintenance_rule_runs prior where prior.rule_id=rule.id and prior.ticket_id=work.id)
  order by (work.data->>'resolution_due_at')::timestamptz,rule.id
  limit 100
$$;
revoke all on function public.app_maintenance_escalation_candidates(uuid) from public,anon,authenticated;
grant execute on function public.app_maintenance_escalation_candidates(uuid) to service_role;

create function public.app_maintenance_run_escalations()
returns integer language plpgsql set search_path=public,pg_catalog as $$
declare candidate record; item public.app_records; count_applied integer:=0;
begin
  for candidate in select * from public.app_maintenance_escalation_candidates() limit 40 loop
    select * into item from public.app_records where id=candidate.ticket_id for update skip locked;
    if item.id is null or not exists(
      select 1 from public.app_maintenance_escalation_candidates(candidate.rule_id) where ticket_id=item.id
    ) or not exists(select 1 from public.app_records where id=candidate.rule_id and status='active')
    then continue;end if;
    insert into public.app_maintenance_rule_runs(rule_id,ticket_id,lead_id)
      values(candidate.rule_id,item.id,candidate.lead_id) on conflict do nothing;
    if not found then continue;end if;
    update public.app_records set assignee_id=candidate.lead_id,
      data=data||jsonb_build_object('assignee',candidate.lead_id),version=version+1,updated_at=now() where id=item.id;
    insert into public.app_events(record_id,type,detail) values(item.id,'automated_escalation',
      jsonb_build_object('rule',candidate.rule_id,'assignee',candidate.lead_id));
    count_applied:=count_applied+1;
  end loop;
  return count_applied;
end;
$$;
revoke all on function public.app_maintenance_run_escalations() from public,anon,authenticated;
grant execute on function public.app_maintenance_run_escalations() to service_role;

create index app_maintenance_events_status on public.app_events(record_id,created_at) where type='status_changed';

create function public.app_stamp_maintenance_cost()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  if new.kind='work_cost' and new.status='posted' then
    if tg_op='INSERT' or old.status<>'posted' then
      new.data:=new.data||jsonb_build_object('posted_at',clock_timestamp());
    else
      new.data:=new.data||jsonb_build_object('posted_at',coalesce((old.data->>'posted_at')::timestamptz,old.created_at));
    end if;
  end if;
  return new;
end;
$$;
create trigger app_stamp_maintenance_cost before insert or update on public.app_records
  for each row execute function public.app_stamp_maintenance_cost();

create function public.app_maintenance_report_rows(p_property uuid,p_from timestamptz,p_through timestamptz)
returns table(item jsonb,priority text,reopened_at timestamptz)
language sql stable set search_path=public,pg_catalog as $$
  select to_jsonb(record),coalesce(parent.data->>'priority',record.data->>'priority','Routine'),reopening.stamp
  from public.app_records record
  left join public.app_records parent on record.kind='work_cost' and parent.id=record.parent_id and parent.location_id=record.location_id
  left join lateral (
    select min(event.created_at) as stamp
    from public.app_events event
    where record.kind='ticket' and event.record_id=record.id and event.type='status_changed'
      and event.detail->>'from'='completed' and event.detail->>'to'='in_progress'
      and event.created_at>=p_from and event.created_at<p_through
  ) reopening on true
  where (p_property is null or record.location_id=p_property)
    and (
      (record.kind='request' and (record.status not in ('resolved','declined','cancelled')
        or record.created_at>=p_from and record.created_at<p_through
        or (record.data->>'completed_at')::timestamptz>=p_from and (record.data->>'completed_at')::timestamptz<p_through))
      or (record.kind='ticket' and (
        (record.data->>'completed_at')::timestamptz>=p_from and (record.data->>'completed_at')::timestamptz<p_through
        or record.data ? 'preventive' and coalesce(record.starts_at,record.created_at)>=p_from and coalesce(record.starts_at,record.created_at)<p_through
        or reopening.stamp is not null))
      or (record.kind='work_cost' and record.status='posted' and (
        coalesce((record.data->>'posted_at')::timestamptz,record.created_at)>=p_from and coalesce((record.data->>'posted_at')::timestamptz,record.created_at)<p_through
        or record.data->>'cost_type'='Labor' and record.starts_at>=p_from and record.starts_at<p_through))
    )
  order by record.id
$$;
revoke all on function public.app_maintenance_report_rows(uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.app_maintenance_report_rows(uuid,timestamptz,timestamptz) to service_role;

create function public.app_maintenance_billback_totals(p_orders uuid[])
returns table(order_id uuid,total bigint)
language sql stable set search_path=public,pg_catalog as $$
  select cost.parent_id,sum(cost.amount_cents)
  from public.app_records cost
  where cost.kind='work_cost' and cost.status='posted' and cost.parent_id=any(p_orders)
  group by cost.parent_id
$$;
revoke all on function public.app_maintenance_billback_totals(uuid[]) from public,anon,authenticated;
grant execute on function public.app_maintenance_billback_totals(uuid[]) to service_role;
