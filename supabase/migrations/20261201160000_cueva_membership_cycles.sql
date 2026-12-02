begin;

-- Isolated, opt-in cycle identity. No existing period is enrolled by this
-- migration, and no API role can invoke the preparation or event functions.
create table cueva_private.membership_cycles (
  period_id uuid primary key references public.cueva_periods(id),
  student_id uuid not null references public.cueva_students(id),
  previous_period_id uuid unique,
  opened_at timestamptz not null default clock_timestamp(),
  unique(period_id, student_id),
  foreign key(previous_period_id, student_id)
    references cueva_private.membership_cycles(period_id, student_id),
  check(previous_period_id is distinct from period_id)
);
create unique index membership_one_first_cycle
  on cueva_private.membership_cycles(student_id) where previous_period_id is null;

-- Append-only evidence; never rewrite a paid cycle or erase a reversal.
create table cueva_private.membership_cycle_events (
  event_no bigint generated always as identity primary key,
  period_id uuid not null references cueva_private.membership_cycles(period_id),
  kind text not null check(kind in ('settled','reopened','review_required')),
  payment_id uuid unique references public.cueva_payments(id),
  reversal_id uuid unique references public.cueva_reversals(id),
  review_event_no bigint unique references cueva_private.membership_cycle_events(event_no),
  starts_on date,
  expires_on date,
  anchor_day smallint,
  recorded_at timestamptz not null default clock_timestamp(),
  check (
    (kind = 'settled' and (payment_id is null) <> (review_event_no is null) and reversal_id is null
     and starts_on is not null and expires_on is not null and starts_on < expires_on
     and anchor_day is not null and anchor_day between 1 and 31)
    or (kind = 'review_required' and payment_id is not null and reversal_id is null and review_event_no is null
     and starts_on is null and expires_on is null and anchor_day is null)
    or (kind = 'reopened' and payment_id is null and reversal_id is not null and review_event_no is null
     and starts_on is null and expires_on is null and anchor_day is null)
  )
);
create index membership_events_latest
  on cueva_private.membership_cycle_events(period_id,event_no desc);
alter table cueva_private.membership_cycles enable row level security;
alter table cueva_private.membership_cycle_events enable row level security;
revoke all on cueva_private.membership_cycles,cueva_private.membership_cycle_events
  from public,anon,authenticated,service_role;
revoke all on sequence cueva_private.membership_cycle_events_event_no_seq
  from public,anon,authenticated,service_role;

-- One canonical balance: existing ledger, including reversals.
-- No new public RPC; a future wrapper will expose only the permitted flow.
-- Expected predecessor is an idempotency key for opening a cycle. A retry
-- cannot silently open the following cycle after the original is paid.
create function cueva_private.membership_prepare_cycle(
  p_student uuid, p_expected_previous uuid
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid := auth.uid();
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  is_active boolean;
  existing_id uuid;
  previous_event cueva_private.membership_cycle_events;
  due_date date;
  month_date date;
  price public.cueva_prices;
  new_id uuid;
begin
  if actor_id is null or p_student is null or
    (not coalesce(cueva_private.billing_admin(),false)
      and cueva_private.receipt_student() is distinct from p_student)
  then raise exception 'Acceso restringido' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(903004001);
  select s.active into is_active from public.cueva_students s where s.id=p_student for update;
  if not found or not is_active then
    raise exception 'Alumno no disponible' using errcode='42501';
  end if;

  select c.period_id into existing_id from cueva_private.membership_cycles c
    where c.student_id=p_student and c.previous_period_id is not distinct from p_expected_previous;
  if found then return existing_id; end if;

  -- Do not silently adopt legacy periods, including fully paid ones.
  if exists(select 1 from public.cueva_periods p where p.student_id=p_student
    and not exists(select 1 from cueva_private.membership_cycles c where c.period_id=p.id))
  then raise exception 'Historial anterior requiere conciliación' using errcode='P0001'; end if;

  if p_expected_previous is null then
    due_date := today;
  else
    if not exists(select 1 from cueva_private.membership_cycles c
      where c.period_id=p_expected_previous and c.student_id=p_student)
    then raise exception 'Ciclo no disponible' using errcode='42501'; end if;
    select e.* into previous_event from cueva_private.membership_cycle_events e
      where e.period_id=p_expected_previous order by e.event_no desc limit 1;
    if not found or previous_event.kind <> 'settled' then
      raise exception 'La cuota anterior no está confirmada' using errcode='P0001';
    end if;
    -- Any reopened or ambiguous older cycle prevents new obligations.
    if exists (
      select 1 from cueva_private.membership_cycles c
      left join lateral (select e.kind from cueva_private.membership_cycle_events e
        where e.period_id=c.period_id order by e.event_no desc limit 1) e on true
      where c.student_id=p_student and
        (e.kind is distinct from 'settled' or cueva_private.receipt_balance(c.period_id) <> 0)
    ) then raise exception 'La membresía requiere conciliación' using errcode='P0001'; end if;
    due_date := previous_event.expires_on;
  end if;
  month_date := date_trunc('month',due_date::timestamp)::date;
  -- Legacy month uniqueness remains intact. Ambiguous/colliding cycles must
  -- be handled by an explicit transition, never by rewriting the old month.
  if exists(select 1 from public.cueva_periods p where p.student_id=p_student and p.month=month_date)
  then raise exception 'El mes ya tiene una cuota; requiere conciliación' using errcode='P0001'; end if;
  select p.* into price from public.cueva_prices p
    where p.effective_month<=date_trunc('month',today::timestamp)::date
    order by p.effective_month desc limit 1;
  if not found then raise exception 'Configurá un precio general' using errcode='P0001'; end if;
  new_id := gen_random_uuid();
  insert into public.cueva_periods(id,student_id,month,due_on,cents,price_id,actor)
    values(new_id,p_student,month_date,due_date,price.cents,price.id,actor_id);
  insert into cueva_private.membership_cycles(period_id,student_id,previous_period_id)
    values(new_id,p_student,p_expected_previous);
  return new_id;
end $$;

-- The existing ledger is the only authority for money. Its after-insert
-- triggers run inside the same financial transaction for both cash and
-- receipt approvals. Unmapped legacy periods have no new effects.
create function cueva_private.membership_payment_event()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  cycle cueva_private.membership_cycles;
  last_event cueva_private.membership_cycle_events;
  previous_event cueva_private.membership_cycle_events;
  effective_date date;
  dates record;
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  select c.* into cycle from cueva_private.membership_cycles c where c.period_id=new.period_id;
  if not found then return new; end if;
  perform pg_advisory_xact_lock(903004001);
  if new.paid_on > today then
    raise exception 'La fecha de pago no puede ser futura' using errcode='22023';
  end if;
  if cueva_private.receipt_balance(new.period_id) <> 0 then return new; end if;
  select e.* into last_event from cueva_private.membership_cycle_events e
    where e.period_id=new.period_id order by e.event_no desc limit 1;
  if last_event.kind = 'settled' then
    raise exception 'Ciclo ya confirmado' using errcode='23505';
  end if;

  -- Reconfirming an earlier cycle with a successor cannot silently change
  -- later coverage. Keep the real payment, but record review-required.
  if exists(select 1 from cueva_private.membership_cycles c where c.previous_period_id=new.period_id)
    or exists(select 1 from cueva_private.membership_cycles c
      left join lateral (select e.kind from cueva_private.membership_cycle_events e
        where e.period_id=c.period_id order by e.event_no desc limit 1) e on true
      where c.student_id=cycle.student_id and c.period_id<>new.period_id
        and e.kind is distinct from 'settled')
  then
    insert into cueva_private.membership_cycle_events(period_id,kind,payment_id)
      values(new.period_id,'review_required',new.id);
    return new;
  end if;
  if cycle.previous_period_id is not null then
    select e.* into previous_event from cueva_private.membership_cycle_events e
      where e.period_id=cycle.previous_period_id order by e.event_no desc limit 1;
    if not found or previous_event.kind <> 'settled' then
      insert into cueva_private.membership_cycle_events(period_id,kind,payment_id)
        values(new.period_id,'review_required',new.id);
      return new;
    end if;
  end if;
  -- Actual complete-payment date is max effective date of non-reversed
  -- confirmed components, independent of their order of registration.
  select max(m.paid_on) into effective_date from public.cueva_payments m
    where m.period_id=new.period_id and not exists
      (select 1 from public.cueva_reversals r where r.payment_id=m.id);
  select * into dates from cueva_private.membership_cycle_dates(
    effective_date,previous_event.expires_on,previous_event.anchor_day);
  insert into cueva_private.membership_cycle_events(
    period_id,kind,payment_id,starts_on,expires_on,anchor_day
  ) values(new.period_id,'settled',new.id,dates.starts_on,dates.expires_on,dates.anchor_day);
  return new;
end $$;

create function cueva_private.membership_reversal_event()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  target uuid;
  last_kind text;
begin
  select m.period_id into target from public.cueva_payments m
    join cueva_private.membership_cycles c on c.period_id=m.period_id
    where m.id=new.payment_id;
  if not found then return new; end if;
  perform pg_advisory_xact_lock(903004001);
  select e.kind into last_kind from cueva_private.membership_cycle_events e
    where e.period_id=target order by e.event_no desc limit 1;
  if last_kind in ('settled','review_required') and cueva_private.receipt_balance(target)>0 then
    insert into cueva_private.membership_cycle_events(period_id,kind,reversal_id)
      values(target,'reopened',new.id);
  end if;
  return new;
end $$;

revoke all on function cueva_private.membership_prepare_cycle(uuid,uuid),
  cueva_private.membership_payment_event(), cueva_private.membership_reversal_event()
  from public,anon,authenticated,service_role;

create trigger cueva_membership_payment_event after insert on public.cueva_payments
  for each row execute function cueva_private.membership_payment_event();
create trigger cueva_membership_reversal_event after insert on public.cueva_reversals
  for each row execute function cueva_private.membership_reversal_event();

commit;
