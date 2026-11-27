create function public.app_set_ticket_deadline()
returns trigger language plpgsql set search_path = public, pg_catalog as $$
declare
  target_hours integer;
  deadline timestamptz;
  policy_field text;
begin
  if new.kind <> 'ticket' then return new; end if;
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
      deadline := new.created_at + make_interval(hours => target_hours);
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
