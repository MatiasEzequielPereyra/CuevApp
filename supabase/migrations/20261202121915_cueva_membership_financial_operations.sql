begin;

-- The legacy app remains operational until an authorized activation.
create table cueva_private.membership_rollout (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false,
  paused boolean not null default false
);
insert into cueva_private.membership_rollout default values;
alter table cueva_private.membership_rollout enable row level security;
revoke all on cueva_private.membership_rollout from public,anon,authenticated,service_role;

-- Calendar periods keep their uniqueness. Renewal period IDs are governed
-- separately by the unique predecessor chain in membership_cycles.
-- No FK targets the calendar key. RESTRICT rejects unexpected dependencies.
alter table public.cueva_periods add column renewal_cycle boolean not null default false;
update public.cueva_periods p set renewal_cycle=true
where exists(select 1 from cueva_private.membership_cycles c where c.period_id=p.id);
create unique index cueva_periods_legacy_student_month
  on public.cueva_periods(student_id,month) where not renewal_cycle;
alter table public.cueva_periods drop constraint cueva_periods_student_id_month_key restrict;

create function cueva_private.membership_legacy_period_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if old.renewal_cycle is distinct from new.renewal_cycle
      or (old.renewal_cycle and new.due_on is distinct from old.due_on) then
      raise exception 'Usá la corrección de vigencia de la membresía' using errcode='P0001';
    end if;
  elsif not new.renewal_cycle and exists (
    select 1 from cueva_private.membership_cycles c where c.student_id=new.student_id
  ) then
    raise exception 'La cuota de este alumno se abre por renovación' using errcode='P0001';
  end if;
  return new;
end $$;
revoke all on function cueva_private.membership_legacy_period_guard() from public,anon,authenticated,service_role;
create trigger cueva_membership_period_guard before insert or update of due_on, renewal_cycle
  on public.cueva_periods for each row execute function cueva_private.membership_legacy_period_guard();

create function cueva_private.membership_legacy_schedule_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from cueva_private.membership_cycles c where c.student_id=new.student_id) then
    raise exception 'Usá la corrección de vigencia de la membresía' using errcode='P0001';
  end if;
  return new;
end $$;
revoke all on function cueva_private.membership_legacy_schedule_guard() from public,anon,authenticated,service_role;
create trigger cueva_membership_schedule_guard before insert on public.cueva_due_schedules
  for each row execute function cueva_private.membership_legacy_schedule_guard();

create table cueva_private.membership_due_adjustments (
  ordinal bigint generated always as identity primary key,
  operation_id uuid not null unique,
  period_id uuid not null references cueva_private.membership_cycles(period_id),
  settlement_no bigint not null references cueva_private.membership_cycle_events(event_no),
  previous_due date not null,
  corrected_due date not null,
  reason text not null check(length(reason) between 3 and 300),
  actor uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp()
);
create index membership_adjustments_latest
  on cueva_private.membership_due_adjustments(settlement_no,ordinal desc);
alter table cueva_private.membership_due_adjustments enable row level security;
revoke all on cueva_private.membership_due_adjustments from public,anon,authenticated,service_role;
revoke all on sequence cueva_private.membership_due_adjustments_ordinal_seq
  from public,anon,authenticated,service_role;

create function cueva_private.membership_effective_due(p_event bigint,p_calculated date)
returns date language sql stable security invoker set search_path='' as $$
  select coalesce((select a.corrected_due from cueva_private.membership_due_adjustments a
    where a.settlement_no=p_event order by a.ordinal desc limit 1),p_calculated)
$$;

create function cueva_private.membership_actor(p_student uuid)
returns uuid language plpgsql stable security invoker set search_path='' as $$
declare own_student uuid := cueva_private.receipt_student();
begin
  if p_student is not null and cueva_private.billing_admin() then return p_student; end if;
  if own_student is not null and (p_student is null or p_student=own_student) then return own_student; end if;
  raise exception 'Acceso restringido' using errcode='42501';
end $$;

create function cueva_private.membership_enabled()
returns boolean language sql stable security invoker set search_path='' as $$
  select coalesce((select r.enabled and not r.paused from cueva_private.membership_rollout r where r.singleton),false)
$$;


-- A legitimate replacement may have a different effective date. Preserve
-- coverage already granted to downstream cycles by explicit administrative
-- decision, never by fabricating a payment date or changing historical rows.
create table cueva_private.membership_reconciliations (
  operation_id uuid primary key,
  review_event_no bigint not null unique references cueva_private.membership_cycle_events(event_no),
  period_id uuid not null references cueva_private.membership_cycles(period_id),
  actor uuid not null references auth.users(id),
  reason text not null check(length(reason) between 3 and 300),
  evidence jsonb not null,
  fingerprint text not null check(fingerprint=md5(evidence::text)),
  recorded_at timestamptz not null default clock_timestamp()
);
alter table cueva_private.membership_reconciliations enable row level security;
revoke all on cueva_private.membership_reconciliations from public,anon,authenticated,service_role;

-- Work on the first unresolved cycle in predecessor order. A balance still
-- owed requires a real payment, not reconciliation. An earlier unresolved
-- cycle must be handled first. The candidate is read-only and CAS-bound.
create function cueva_private.membership_reconciliation_evidence(p_student uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $
declare
  target cueva_private.membership_cycle_events;
  original cueva_private.membership_cycle_events;
  predecessor cueva_private.membership_cycle_events;
  cycle cueva_private.membership_cycles;
  paid_on date;
  ledger jsonb;
  coverage_start date;
  coverage_end date;
  coverage_anchor smallint;
  previous_due date;
  previous_anchor smallint;
  calculated record;
  decision text;
begin
  if not exists(select 1 from public.cueva_students s where s.id=p_student and s.active)
    or exists(select 1 from public.cueva_periods p where p.student_id=p_student and not p.renewal_cycle)
  then return null; end if;
  with recursive chain as (
    select c.period_id,0 as depth from cueva_private.membership_cycles c
    where c.student_id=p_student and c.previous_period_id is null
    union all
    select c.period_id,ch.depth+1 from chain ch
    join cueva_private.membership_cycles c on c.previous_period_id=ch.period_id
  )
  select e.* into target from chain ch
  left join lateral (select a.* from cueva_private.membership_cycle_events a
    where a.period_id=ch.period_id order by a.event_no desc limit 1) e on true
  where e.kind is distinct from 'settled' order by ch.depth limit 1;
  if not found or target.kind is distinct from 'review_required'
    or cueva_private.receipt_balance(target.period_id) is distinct from 0::numeric
  then return null; end if;
  select c.* into strict cycle from cueva_private.membership_cycles c where c.period_id=target.period_id;
  if cycle.previous_period_id is not null then
    select e.* into predecessor from cueva_private.membership_cycle_events e
    where e.period_id=cycle.previous_period_id order by e.event_no desc limit 1;
    if predecessor.kind is distinct from 'settled' then return null; end if;
  end if;
  select max(m.paid_on),jsonb_agg(jsonb_build_object('id',m.id,'paid_on',m.paid_on,'cents',m.cents::text) order by m.id)
  into paid_on,ledger from public.cueva_payments m where m.period_id=target.period_id
    and not exists(select 1 from public.cueva_reversals r where r.payment_id=m.id);
  if paid_on is null or not exists(select 1 from public.cueva_payments m
    where m.id=target.payment_id and m.period_id=target.period_id
      and not exists(select 1 from public.cueva_reversals r where r.payment_id=m.id))
  then return null; end if;

  select e.* into original from cueva_private.membership_cycle_events e
  where e.period_id=target.period_id and e.kind='settled' and e.event_no<target.event_no
  order by e.event_no desc limit 1;
  if found then
    coverage_start:=original.starts_on;
    coverage_end:=cueva_private.membership_effective_due(original.event_no,original.expires_on);
    coverage_anchor:=case when coverage_end=original.expires_on then original.anchor_day
      else extract(day from coverage_end)::smallint end;
    decision:='preserve_granted_coverage';
  else
    previous_due:=cueva_private.membership_effective_due(predecessor.event_no,predecessor.expires_on);
    previous_anchor:=case when previous_due=predecessor.expires_on then predecessor.anchor_day
      else extract(day from previous_due)::smallint end;
    select * into calculated from cueva_private.membership_cycle_dates(paid_on,previous_due,previous_anchor);
    coverage_start:=calculated.starts_on;
    coverage_end:=calculated.expires_on;
    coverage_anchor:=calculated.anchor_day;
    decision:='derive_from_confirmed_payment';
  end if;
  return jsonb_build_object('period_id',target.period_id,'review_event_no',target.event_no::text,
    'paid_on',paid_on,'starts_on',coverage_start,'expires_on',coverage_end,'anchor_day',coverage_anchor,
    'decision',decision,'original_event_no',original.event_no::text,'predecessor_event_no',predecessor.event_no::text,
    'review_payment_id',target.payment_id,'payments',ledger);
end $;
revoke all on function cueva_private.membership_reconciliation_evidence(uuid) from public,anon,authenticated,service_role;

create function cueva_private.membership_reconcile(
  p_operation uuid,p_student uuid,p_period uuid,p_fingerprint text,p_reason text
) returns uuid language plpgsql security definer set search_path='' as $
declare
  actor_id uuid:=auth.uid();
  note text:=btrim(p_reason);
  prior cueva_private.membership_reconciliations;
  evidence jsonb;
  event_id bigint;
begin
  if not coalesce(cueva_private.billing_admin(),false) then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if p_operation is null or p_student is null or p_period is null
    or coalesce(p_fingerprint,'') !~ '^[a-f0-9]{32} on cueva_private.membership_cycles(student_id,opened_at,period_id);

-- Scope the read by the session, and expose the exact expected predecessor
-- used for the next payment. Reading a quote never opens a debt.
create function cueva_private.membership_cycle_snapshot(p_student uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  target uuid := cueva_private.membership_actor(p_student);
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  active_student boolean;
  latest cueva_private.membership_cycles;
  last_event cueva_private.membership_cycle_events;
  covered record;
  quota public.cueva_periods;
  offer_previous uuid;
  amount bigint;
  due date;
  state text;
  needs_review boolean;
  history jsonb;
  receipts jsonb;
  reconciliation jsonb;
begin
  if not exists(select 1 from cueva_private.membership_rollout r where r.singleton and r.enabled) then return null; end if;
  select s.active into active_student from public.cueva_students s where s.id=target;
  if not found then raise exception 'Alumno no disponible' using errcode='42501'; end if;

  select c.* into latest from cueva_private.membership_cycles c
  where c.student_id=target and not exists (
    select 1 from cueva_private.membership_cycles successor where successor.previous_period_id=c.period_id
  );
  needs_review := exists(select 1 from public.cueva_periods p where p.student_id=target and not p.renewal_cycle)
    or exists(select 1 from cueva_private.membership_cycles c
      left join lateral (select e.kind from cueva_private.membership_cycle_events e
        where e.period_id=c.period_id order by e.event_no desc limit 1) last on true
      where c.student_id=target and c.period_id<>latest.period_id and last.kind is distinct from 'settled');

  select e.* into last_event from cueva_private.membership_cycle_events e
  where e.period_id=latest.period_id order by e.event_no desc limit 1;

  select c.period_id, last.event_no,
    cueva_private.membership_effective_due(last.event_no,last.expires_on) as expires_on
  into covered
  from cueva_private.membership_cycles c
  cross join lateral (select e.* from cueva_private.membership_cycle_events e
    where e.period_id=c.period_id order by e.event_no desc limit 1) last
  where c.student_id=target and last.kind='settled'
  order by last.starts_on desc,last.event_no desc limit 1;

  if latest.period_id is not null and last_event.kind is distinct from 'settled' then
    select p.* into quota from public.cueva_periods p where p.id=latest.period_id;
    offer_previous:=latest.previous_period_id;
    amount:=quota.cents;
    due:=quota.due_on;
    state:='open';
    select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'state',r.state,
      'submitted_at',r.submitted_at,'resolved_at',r.resolved_at,'rejection_reason',r.rejection_reason)
      order by r.submitted_at desc,r.id),'[]'::jsonb)
    into receipts from public.cueva_payment_receipts r where r.period_id=quota.id;
  else
    offer_previous:=latest.period_id;
    due:=coalesce(covered.expires_on,today);
    select p.cents into amount from public.cueva_prices p
    where p.effective_month<=date_trunc('month',today::timestamp)::date
    order by p.effective_month desc limit 1;
    state:=case when amount is null then 'price_missing' else 'offered' end;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'cents',p.cents::text,
    'due_on',p.due_on,'balance',cueva_private.receipt_balance(p.id)::text,
    'last_paid_on',(select max(m.paid_on) from public.cueva_payments m where m.period_id=p.id
      and not exists(select 1 from public.cueva_reversals r where r.payment_id=m.id)),
    'receipts',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'state',r.state,
      'submitted_at',r.submitted_at,'resolved_at',r.resolved_at,'rejection_reason',r.rejection_reason)
      order by r.submitted_at desc,r.id),'[]'::jsonb)
      from public.cueva_payment_receipts r where r.period_id=p.id),
    'expires_on',cueva_private.membership_effective_due(last.event_no,last.expires_on),
    'state',coalesce(last.kind,'open'))
    order by c.opened_at desc,c.period_id),'[]'::jsonb)
  into history from cueva_private.membership_cycles c join public.cueva_periods p on p.id=c.period_id
  left join lateral (select e.* from cueva_private.membership_cycle_events e
    where e.period_id=p.id order by e.event_no desc limit 1) last on true
  where c.student_id=target;

  if needs_review or last_event.kind='review_required' then
    if cueva_private.billing_admin() then
      reconciliation:=cueva_private.membership_reconciliation_evidence(target);
      if reconciliation is not null then
        reconciliation:=jsonb_build_object('period_id',reconciliation->>'period_id',
          'paid_on',reconciliation->>'paid_on','starts_on',reconciliation->>'starts_on',
          'expires_on',reconciliation->>'expires_on','decision',reconciliation->>'decision',
          'fingerprint',md5(reconciliation::text));
      end if;
    end if;
    return jsonb_build_object('state','review_required','active',active_student,'today',today,
      'enabled',cueva_private.membership_enabled(),'history',history,'reconciliation',reconciliation);
  end if;

  return jsonb_build_object('state',case when active_student then state else 'inactive' end,
    'enabled',cueva_private.membership_enabled(),
    'active',active_student,'today',today,'price',amount::text,'due_on',due,
    'period_id',quota.id,'expected_previous',offer_previous,
    'balance',case when quota.id is not null then cueva_private.receipt_balance(quota.id)::text end,
    'covered_period_id',covered.period_id,'expires_on',covered.expires_on,
    'days_remaining',covered.expires_on-today,'history',history,'receipts',coalesce(receipts,'[]'::jsonb));
end $$;

create function public.cueva_membership_cycle_snapshot(p_student uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select cueva_private.membership_cycle_snapshot(p_student)
$$;
revoke all on function cueva_private.membership_cycle_snapshot(uuid),public.cueva_membership_cycle_snapshot(uuid)
from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_cycle_snapshot(uuid),public.cueva_membership_cycle_snapshot(uuid)
to authenticated;

create function cueva_private.membership_overview()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  metrics jsonb;
begin
  if not cueva_private.billing_admin() then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if not exists(select 1 from cueva_private.membership_rollout r where r.singleton and r.enabled) then return null; end if;
  with coverage as (
    select c.student_id, max(cueva_private.membership_effective_due(last.event_no,last.expires_on))
      filter(where last.kind='settled') as expires_on,
      bool_or(last.kind='review_required' or (last.kind='reopened' and exists(
        select 1 from cueva_private.membership_cycles successor where successor.previous_period_id=c.period_id
      ))) as needs_review
    from cueva_private.membership_cycles c join public.cueva_students s on s.id=c.student_id and s.active
    left join lateral (select e.* from cueva_private.membership_cycle_events e
      where e.period_id=c.period_id order by e.event_no desc limit 1) last on true
    group by c.student_id
  )
  select jsonb_build_object(
    'current',count(*) filter(where expires_on>today+3),
    'expiring',count(*) filter(where expires_on between today and today+3),
    'overdue',count(*) filter(where expires_on<today)
  ) into metrics from coverage where not coalesce(needs_review,false);
  return metrics;
end $$;
create function public.cueva_membership_overview()
returns jsonb language sql stable security invoker set search_path='' as $$
  select cueva_private.membership_overview()
$$;
revoke all on function cueva_private.membership_overview(),public.cueva_membership_overview()
from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_overview(),public.cueva_membership_overview()
to authenticated;

create function cueva_private.membership_open(p_student uuid,p_previous uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare target uuid := cueva_private.membership_actor(p_student);
begin
  perform pg_advisory_xact_lock(903004001);
  if not cueva_private.membership_enabled() then raise exception 'Renovación no habilitada' using errcode='P0001'; end if;
  return cueva_private.membership_prepare_cycle(target,p_previous);
end $$;

create function cueva_private.membership_cash_payment(
  p_operation uuid,p_student uuid,p_previous uuid,p_cents text,p_paid_on date
) returns uuid language plpgsql security definer set search_path='' as $$
declare quota uuid;
begin
  if p_student is null or not cueva_private.billing_admin() then
    raise exception 'Acceso restringido' using errcode='42501';
  end if;
  quota := cueva_private.membership_open(p_student,p_previous);
  return cueva_private.billing_write_guarded(p_operation,jsonb_build_object(
    'kind','payment','student_id',p_student,'period_id',quota,'cents',p_cents,
    'paid_on',p_paid_on,'method','efectivo'));
end $$;

create function cueva_private.membership_adjust_due(
  p_operation uuid,p_student uuid,p_period uuid,p_expected date,p_due date,p_reason text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid := auth.uid();
  note text := btrim(p_reason);
  prior cueva_private.membership_due_adjustments;
  cycle_event cueva_private.membership_cycle_events;
  current_due date;
begin
  if not cueva_private.billing_admin() then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if p_operation is null or p_student is null or p_period is null or p_expected is null or p_due is null
    or p_due not between date '1900-01-01' and date '2100-12-31'
    or coalesce(length(note),0) not between 3 and 300 then
    raise exception 'Corrección inválida' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(903004001);
  if not cueva_private.membership_enabled() then raise exception 'Renovación no habilitada' using errcode='P0001'; end if;
  if not exists(select 1 from cueva_private.membership_cycles c where c.period_id=p_period and c.student_id=p_student)
  then raise exception 'Ciclo no disponible' using errcode='42501'; end if;
  select a.* into prior from cueva_private.membership_due_adjustments a where a.operation_id=p_operation;
  if found then
    if prior.actor=actor_id and prior.period_id=p_period and prior.previous_due=p_expected
      and prior.corrected_due=p_due and prior.reason=note then return p_operation; end if;
    raise exception 'Operación reutilizada con datos diferentes' using errcode='23505';
  end if;
  if exists(select 1 from cueva_private.membership_cycles c where c.previous_period_id=p_period) then
    raise exception 'El ciclo siguiente ya existe y requiere revisión' using errcode='P0001';
  end if;
  select e.* into cycle_event from cueva_private.membership_cycle_events e
  where e.period_id=p_period order by e.event_no desc limit 1;
  if not found or cycle_event.kind<>'settled' or p_due<=cycle_event.starts_on then
    raise exception 'La corrección requiere vigencia confirmada y una fecha posterior al inicio' using errcode='P0001';
  end if;
  current_due:=cueva_private.membership_effective_due(cycle_event.event_no,cycle_event.expires_on);
  if current_due<>p_expected or current_due=p_due then
    raise exception 'Revisá el vencimiento vigente antes de corregirlo' using errcode='P0001';
  end if;
  insert into cueva_private.membership_due_adjustments(
    operation_id,period_id,settlement_no,previous_due,corrected_due,reason,actor
  ) values(p_operation,p_period,cycle_event.event_no,current_due,p_due,note,actor_id);
  return p_operation;
end $$;

create function public.cueva_membership_open(p_student uuid,p_previous uuid)
returns uuid language sql security invoker set search_path='' as $$
  select cueva_private.membership_open(p_student,p_previous)
$$;
create function public.cueva_membership_cash_payment(
  p_operation uuid,p_student uuid,p_previous uuid,p_cents text,p_paid_on date
) returns uuid language sql security invoker set search_path='' as $$
  select cueva_private.membership_cash_payment(p_operation,p_student,p_previous,p_cents,p_paid_on)
$$;
create function public.cueva_membership_adjust_due(
  p_operation uuid,p_student uuid,p_period uuid,p_expected date,p_due date,p_reason text
) returns uuid language sql security invoker set search_path='' as $$
  select cueva_private.membership_adjust_due(p_operation,p_student,p_period,p_expected,p_due,p_reason)
$$;
revoke all on function
  cueva_private.membership_effective_due(bigint,date), cueva_private.membership_actor(uuid),
  cueva_private.membership_enabled(), cueva_private.membership_open(uuid,uuid),
  cueva_private.membership_cash_payment(uuid,uuid,uuid,text,date),
  cueva_private.membership_adjust_due(uuid,uuid,uuid,date,date,text),
  public.cueva_membership_open(uuid,uuid),
  public.cueva_membership_cash_payment(uuid,uuid,uuid,text,date),
  public.cueva_membership_adjust_due(uuid,uuid,uuid,date,date,text)
from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_open(uuid,uuid),
  cueva_private.membership_cash_payment(uuid,uuid,uuid,text,date),
  cueva_private.membership_adjust_due(uuid,uuid,uuid,date,date,text),
  public.cueva_membership_open(uuid,uuid),
  public.cueva_membership_cash_payment(uuid,uuid,uuid,text,date),
  public.cueva_membership_adjust_due(uuid,uuid,uuid,date,date,text)
to authenticated;


create or replace function cueva_private.membership_prepare_cycle(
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
    due_date := cueva_private.membership_effective_due(previous_event.event_no,previous_event.expires_on);
  end if;
  month_date := date_trunc('month',due_date::timestamp)::date;
  select p.* into price from public.cueva_prices p
    where p.effective_month<=date_trunc('month',today::timestamp)::date
    order by p.effective_month desc limit 1;
  if not found then raise exception 'Configurá un precio general' using errcode='P0001'; end if;
  new_id := gen_random_uuid();
  insert into public.cueva_periods(id,student_id,month,due_on,cents,price_id,actor,renewal_cycle)
    values(new_id,p_student,month_date,due_date,price.cents,price.id,actor_id,true);
  insert into cueva_private.membership_cycles(period_id,student_id,previous_period_id)
    values(new_id,p_student,p_expected_previous);
  return new_id;
end $$;

create or replace function cueva_private.membership_payment_event()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  cycle cueva_private.membership_cycles;
  last_event cueva_private.membership_cycle_events;
  previous_event cueva_private.membership_cycle_events;
  original_settlement cueva_private.membership_cycle_events;
  successor cueva_private.membership_cycles;
  effective_date date;
  dates record;
  previous_due date;
  previous_anchor smallint;
  restored_due date;
  restored_anchor smallint;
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

  if exists(select 1 from cueva_private.membership_cycles c
      left join lateral (select e.kind from cueva_private.membership_cycle_events e
        where e.period_id=c.period_id order by e.event_no desc limit 1) e on true
      where c.student_id=cycle.student_id and c.opened_at<cycle.opened_at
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
  previous_due := cueva_private.membership_effective_due(previous_event.event_no,previous_event.expires_on);
  previous_anchor := case when previous_due=previous_event.expires_on then previous_event.anchor_day
    else extract(day from previous_due)::smallint end;
  select * into dates from cueva_private.membership_cycle_dates(effective_date,previous_due,previous_anchor);
  restored_due := dates.expires_on;
  restored_anchor := dates.anchor_day;
  select c.* into successor from cueva_private.membership_cycles c where c.previous_period_id=new.period_id;
  if found then
    -- The successor used the settlement in effect when it opened. Restore
    -- only exactly equivalent coverage and preserve that successor untouched.
    select e.* into original_settlement from cueva_private.membership_cycle_events e
      where e.period_id=new.period_id and e.kind='settled' and e.recorded_at<=successor.opened_at
      order by e.event_no desc limit 1;
    if dates.starts_on is distinct from original_settlement.starts_on
      or dates.expires_on is distinct from original_settlement.expires_on
      or dates.anchor_day is distinct from original_settlement.anchor_day then
      insert into cueva_private.membership_cycle_events(period_id,kind,payment_id)
        values(new.period_id,'review_required',new.id);
      return new;
    end if;
    restored_due := cueva_private.membership_effective_due(original_settlement.event_no,original_settlement.expires_on);
    restored_anchor := case when restored_due=original_settlement.expires_on then original_settlement.anchor_day
      else extract(day from restored_due)::smallint end;
  end if;
  insert into cueva_private.membership_cycle_events(
    period_id,kind,payment_id,starts_on,expires_on,anchor_day
  ) values(new.period_id,'settled',new.id,dates.starts_on,restored_due,restored_anchor);
  return new;
end $$;

create or replace function cueva_private.receipt_check(
  p_student uuid, p_actor uuid, p_period uuid, p_id uuid, p_type text, p_size integer, p_hash text, p_recover boolean
) returns text language plpgsql stable security invoker set search_path = '' as $$
declare
  existing public.cueva_payment_receipts;
begin
  if p_student is null or not exists (
    select 1 from public.cueva_periods p
    where p.id = p_period and p.student_id = p_student
      and (p.renewal_cycle or p.month <= date_trunc('month', now() at time zone 'America/Argentina/Buenos_Aires')::date)
  ) then
    raise exception 'Período no disponible' using errcode = '42501';
  end if;
  if p_id is null or p_type is null or p_type not in ('image/jpeg','image/png','application/pdf')
    or p_size is null or p_size not between 1 and 10485760 or coalesce(p_hash,'') !~ '^[a-f0-9]{64}$' then
    raise exception 'Archivo inválido' using errcode = '22023';
  end if;
  select * into existing from public.cueva_payment_receipts where id = p_id;
  if found then
    if existing.period_id = p_period and existing.submitted_by = p_actor and existing.file_hash = p_hash
      and existing.media_type = p_type and existing.file_size = p_size then
      return 'submitted';
    end if;
    raise exception 'Operación ya utilizada' using errcode = '23505';
  end if;
  if cueva_private.receipt_balance(p_period) <= 0 then
    raise exception 'La cuota está saldada' using errcode = 'P0001';
  end if;
  select * into existing from public.cueva_payment_receipts where period_id = p_period and state = 'pending';
  if found then
    if p_recover and existing.submitted_by = p_actor and existing.media_type = p_type
      and existing.file_size = p_size and existing.file_hash = p_hash then
      return 'submitted';
    end if;
    raise exception 'Ya hay un comprobante pendiente' using errcode = '23505';
  end if;
  return 'eligible';
end;
$$;

create or replace function cueva_private.receipt_periods()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(p.month::text, jsonb_build_object(
    'id', p.id, 'receipts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'state', r.state, 'submitted_at', r.submitted_at,
        'resolved_at', r.resolved_at, 'rejection_reason', r.rejection_reason
      ) order by r.submitted_at desc, r.id)
      from public.cueva_payment_receipts r where r.period_id = p.id
    ), '[]'::jsonb)
  )), '{}'::jsonb)
  from public.cueva_periods p
  where p.student_id = (select cueva_private.receipt_student())
    and not p.renewal_cycle
    and p.month <= date_trunc('month', now() at time zone 'America/Argentina/Buenos_Aires')::date
$$;

create or replace function cueva_private.membership_snapshot()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  member_id uuid;
  member_active boolean;
  local_today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  current_month date := date_trunc('month', local_today::timestamp)::date;
  result jsonb;
begin
  if not cueva_private.ready_for_current_session() then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;

  select i.student_id, s.active into member_id, member_active
  from public.cueva_student_invitations i
  join public.cueva_profiles profile on profile.user_id = i.user_id
  join public.cueva_students s on s.id = i.student_id
  where i.user_id = auth.uid() and profile.role = 'alumno';

  if not found then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;

  with periods as (
    select p.month, p.due_on, p.cents, coalesce(sum(m.cents), 0) as paid,
      max(m.paid_on) as last_paid_on,
      coalesce(jsonb_agg(
        jsonb_build_object('paid_on', m.paid_on, 'cents', m.cents::text)
        order by m.paid_on desc, m.id
      ) filter (where m.id is not null), '[]'::jsonb) as payments
    from public.cueva_periods p
    left join public.cueva_payments m on m.period_id = p.id
      and not exists (select 1 from public.cueva_reversals r where r.payment_id = m.id)
    where p.student_id = member_id and not p.renewal_cycle and p.month <= current_month
    group by p.id
  ), entries as (
    select month, last_paid_on, jsonb_build_object(
      'month', month, 'due_on', due_on, 'cents', cents::text, 'paid', paid::text,
      'balance', (cents - paid)::text, 'payments', payments,
      'status', case when cents = paid then 'paid'
        when due_on < local_today then 'overdue' else 'pending' end
    ) as entry
    from periods
  )
  select jsonb_build_object(
    'active', member_active, 'last_paid_on', max(last_paid_on),
    'current', (select entry from entries where month = current_month),
    'history', coalesce(jsonb_agg(entry order by month desc)
      filter (where month < current_month), '[]'::jsonb)
  ) into result
  from entries;

  return result;
end;
$$;

commit;
 or coalesce(length(note),0) not between 3 and 300
  then raise exception 'Conciliación inválida' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(903004001);
  if not exists(select 1 from cueva_private.membership_cycles c where c.student_id=p_student and c.period_id=p_period)
  then raise exception 'Ciclo no disponible' using errcode='42501'; end if;
  select a.* into prior from cueva_private.membership_reconciliations a where a.operation_id=p_operation;
  if found then
    if prior.actor=actor_id and prior.period_id=p_period and prior.fingerprint=p_fingerprint and prior.reason=note
    then return p_operation; end if;
    raise exception 'Operación reutilizada con datos diferentes' using errcode='23505';
  end if;
  if not cueva_private.membership_enabled() then raise exception 'Renovación no habilitada' using errcode='P0001'; end if;
  perform 1 from public.cueva_students s where s.id=p_student for update;
  evidence:=cueva_private.membership_reconciliation_evidence(p_student);
  if evidence is null or (evidence->>'period_id')::uuid is distinct from p_period
    or md5(evidence::text) is distinct from p_fingerprint
  then raise exception 'La evidencia cambió o hay un saldo anterior pendiente. Actualizá la ficha.' using errcode='P0001'; end if;
  event_id:=(evidence->>'review_event_no')::bigint;
  insert into cueva_private.membership_reconciliations(operation_id,review_event_no,period_id,actor,reason,evidence,fingerprint)
  values(p_operation,event_id,p_period,actor_id,note,evidence,p_fingerprint);
  insert into cueva_private.membership_cycle_events(period_id,kind,review_event_no,starts_on,expires_on,anchor_day)
  values(p_period,'settled',event_id,(evidence->>'starts_on')::date,(evidence->>'expires_on')::date,
    (evidence->>'anchor_day')::smallint);
  return p_operation;
end $;
create function public.cueva_membership_reconcile(p_operation uuid,p_student uuid,p_period uuid,p_fingerprint text,p_reason text)
returns uuid language sql security invoker set search_path='' as $
  select cueva_private.membership_reconcile(p_operation,p_student,p_period,p_fingerprint,p_reason)
$;
revoke all on function cueva_private.membership_reconcile(uuid,uuid,uuid,text,text),
  public.cueva_membership_reconcile(uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_reconcile(uuid,uuid,uuid,text,text),
  public.cueva_membership_reconcile(uuid,uuid,uuid,text,text) to authenticated;

create index membership_cycles_by_student on cueva_private.membership_cycles(student_id,opened_at,period_id);

-- Scope the read by the session, and expose the exact expected predecessor
-- used for the next payment. Reading a quote never opens a debt.
create function cueva_private.membership_cycle_snapshot(p_student uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  target uuid := cueva_private.membership_actor(p_student);
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  active_student boolean;
  latest cueva_private.membership_cycles;
  last_event cueva_private.membership_cycle_events;
  covered record;
  quota public.cueva_periods;
  offer_previous uuid;
  amount bigint;
  due date;
  state text;
  needs_review boolean;
  history jsonb;
  receipts jsonb;
begin
  if not exists(select 1 from cueva_private.membership_rollout r where r.singleton and r.enabled) then return null; end if;
  select s.active into active_student from public.cueva_students s where s.id=target;
  if not found then raise exception 'Alumno no disponible' using errcode='42501'; end if;

  select c.* into latest from cueva_private.membership_cycles c
  where c.student_id=target and not exists (
    select 1 from cueva_private.membership_cycles successor where successor.previous_period_id=c.period_id
  );
  needs_review := exists(select 1 from public.cueva_periods p where p.student_id=target and not p.renewal_cycle)
    or exists(select 1 from cueva_private.membership_cycles c
      left join lateral (select e.kind from cueva_private.membership_cycle_events e
        where e.period_id=c.period_id order by e.event_no desc limit 1) last on true
      where c.student_id=target and c.period_id<>latest.period_id and last.kind is distinct from 'settled');

  select e.* into last_event from cueva_private.membership_cycle_events e
  where e.period_id=latest.period_id order by e.event_no desc limit 1;

  select c.period_id, last.event_no,
    cueva_private.membership_effective_due(last.event_no,last.expires_on) as expires_on
  into covered
  from cueva_private.membership_cycles c
  cross join lateral (select e.* from cueva_private.membership_cycle_events e
    where e.period_id=c.period_id order by e.event_no desc limit 1) last
  where c.student_id=target and last.kind='settled'
  order by last.starts_on desc,last.event_no desc limit 1;

  if latest.period_id is not null and last_event.kind is distinct from 'settled' then
    select p.* into quota from public.cueva_periods p where p.id=latest.period_id;
    offer_previous:=latest.previous_period_id;
    amount:=quota.cents;
    due:=quota.due_on;
    state:='open';
    select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'state',r.state,
      'submitted_at',r.submitted_at,'resolved_at',r.resolved_at,'rejection_reason',r.rejection_reason)
      order by r.submitted_at desc,r.id),'[]'::jsonb)
    into receipts from public.cueva_payment_receipts r where r.period_id=quota.id;
  else
    offer_previous:=latest.period_id;
    due:=coalesce(covered.expires_on,today);
    select p.cents into amount from public.cueva_prices p
    where p.effective_month<=date_trunc('month',today::timestamp)::date
    order by p.effective_month desc limit 1;
    state:=case when amount is null then 'price_missing' else 'offered' end;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'cents',p.cents::text,
    'due_on',p.due_on,'balance',cueva_private.receipt_balance(p.id)::text,
    'last_paid_on',(select max(m.paid_on) from public.cueva_payments m where m.period_id=p.id
      and not exists(select 1 from public.cueva_reversals r where r.payment_id=m.id)),
    'receipts',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'state',r.state,
      'submitted_at',r.submitted_at,'resolved_at',r.resolved_at,'rejection_reason',r.rejection_reason)
      order by r.submitted_at desc,r.id),'[]'::jsonb)
      from public.cueva_payment_receipts r where r.period_id=p.id),
    'expires_on',cueva_private.membership_effective_due(last.event_no,last.expires_on),
    'state',coalesce(last.kind,'open'))
    order by c.opened_at desc,c.period_id),'[]'::jsonb)
  into history from cueva_private.membership_cycles c join public.cueva_periods p on p.id=c.period_id
  left join lateral (select e.* from cueva_private.membership_cycle_events e
    where e.period_id=p.id order by e.event_no desc limit 1) last on true
  where c.student_id=target;

  if needs_review or last_event.kind='review_required' then
    return jsonb_build_object('state','review_required','active',active_student,'today',today,
      'enabled',cueva_private.membership_enabled(),'history',history);
  end if;

  return jsonb_build_object('state',case when active_student then state else 'inactive' end,
    'enabled',cueva_private.membership_enabled(),
    'active',active_student,'today',today,'price',amount::text,'due_on',due,
    'period_id',quota.id,'expected_previous',offer_previous,
    'balance',case when quota.id is not null then cueva_private.receipt_balance(quota.id)::text end,
    'covered_period_id',covered.period_id,'expires_on',covered.expires_on,
    'days_remaining',covered.expires_on-today,'history',history,'receipts',coalesce(receipts,'[]'::jsonb));
end $$;

create function public.cueva_membership_cycle_snapshot(p_student uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select cueva_private.membership_cycle_snapshot(p_student)
$$;
revoke all on function cueva_private.membership_cycle_snapshot(uuid),public.cueva_membership_cycle_snapshot(uuid)
from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_cycle_snapshot(uuid),public.cueva_membership_cycle_snapshot(uuid)
to authenticated;

create function cueva_private.membership_overview()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  metrics jsonb;
begin
  if not cueva_private.billing_admin() then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if not exists(select 1 from cueva_private.membership_rollout r where r.singleton and r.enabled) then return null; end if;
  with coverage as (
    select c.student_id, max(cueva_private.membership_effective_due(last.event_no,last.expires_on))
      filter(where last.kind='settled') as expires_on,
      bool_or(last.kind='review_required' or (last.kind='reopened' and exists(
        select 1 from cueva_private.membership_cycles successor where successor.previous_period_id=c.period_id
      ))) as needs_review
    from cueva_private.membership_cycles c join public.cueva_students s on s.id=c.student_id and s.active
    left join lateral (select e.* from cueva_private.membership_cycle_events e
      where e.period_id=c.period_id order by e.event_no desc limit 1) last on true
    group by c.student_id
  )
  select jsonb_build_object(
    'current',count(*) filter(where expires_on>today+3),
    'expiring',count(*) filter(where expires_on between today and today+3),
    'overdue',count(*) filter(where expires_on<today)
  ) into metrics from coverage where not coalesce(needs_review,false);
  return metrics;
end $$;
create function public.cueva_membership_overview()
returns jsonb language sql stable security invoker set search_path='' as $$
  select cueva_private.membership_overview()
$$;
revoke all on function cueva_private.membership_overview(),public.cueva_membership_overview()
from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_overview(),public.cueva_membership_overview()
to authenticated;

create function cueva_private.membership_open(p_student uuid,p_previous uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare target uuid := cueva_private.membership_actor(p_student);
begin
  perform pg_advisory_xact_lock(903004001);
  if not cueva_private.membership_enabled() then raise exception 'Renovación no habilitada' using errcode='P0001'; end if;
  return cueva_private.membership_prepare_cycle(target,p_previous);
end $$;

create function cueva_private.membership_cash_payment(
  p_operation uuid,p_student uuid,p_previous uuid,p_cents text,p_paid_on date
) returns uuid language plpgsql security definer set search_path='' as $$
declare quota uuid;
begin
  if p_student is null or not cueva_private.billing_admin() then
    raise exception 'Acceso restringido' using errcode='42501';
  end if;
  quota := cueva_private.membership_open(p_student,p_previous);
  return cueva_private.billing_write_guarded(p_operation,jsonb_build_object(
    'kind','payment','student_id',p_student,'period_id',quota,'cents',p_cents,
    'paid_on',p_paid_on,'method','efectivo'));
end $$;

create function cueva_private.membership_adjust_due(
  p_operation uuid,p_student uuid,p_period uuid,p_expected date,p_due date,p_reason text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid := auth.uid();
  note text := btrim(p_reason);
  prior cueva_private.membership_due_adjustments;
  cycle_event cueva_private.membership_cycle_events;
  current_due date;
begin
  if not cueva_private.billing_admin() then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if p_operation is null or p_student is null or p_period is null or p_expected is null or p_due is null
    or p_due not between date '1900-01-01' and date '2100-12-31'
    or coalesce(length(note),0) not between 3 and 300 then
    raise exception 'Corrección inválida' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(903004001);
  if not cueva_private.membership_enabled() then raise exception 'Renovación no habilitada' using errcode='P0001'; end if;
  if not exists(select 1 from cueva_private.membership_cycles c where c.period_id=p_period and c.student_id=p_student)
  then raise exception 'Ciclo no disponible' using errcode='42501'; end if;
  select a.* into prior from cueva_private.membership_due_adjustments a where a.operation_id=p_operation;
  if found then
    if prior.actor=actor_id and prior.period_id=p_period and prior.previous_due=p_expected
      and prior.corrected_due=p_due and prior.reason=note then return p_operation; end if;
    raise exception 'Operación reutilizada con datos diferentes' using errcode='23505';
  end if;
  if exists(select 1 from cueva_private.membership_cycles c where c.previous_period_id=p_period) then
    raise exception 'El ciclo siguiente ya existe y requiere revisión' using errcode='P0001';
  end if;
  select e.* into cycle_event from cueva_private.membership_cycle_events e
  where e.period_id=p_period order by e.event_no desc limit 1;
  if not found or cycle_event.kind<>'settled' or p_due<=cycle_event.starts_on then
    raise exception 'La corrección requiere vigencia confirmada y una fecha posterior al inicio' using errcode='P0001';
  end if;
  current_due:=cueva_private.membership_effective_due(cycle_event.event_no,cycle_event.expires_on);
  if current_due<>p_expected or current_due=p_due then
    raise exception 'Revisá el vencimiento vigente antes de corregirlo' using errcode='P0001';
  end if;
  insert into cueva_private.membership_due_adjustments(
    operation_id,period_id,settlement_no,previous_due,corrected_due,reason,actor
  ) values(p_operation,p_period,cycle_event.event_no,current_due,p_due,note,actor_id);
  return p_operation;
end $$;

create function public.cueva_membership_open(p_student uuid,p_previous uuid)
returns uuid language sql security invoker set search_path='' as $$
  select cueva_private.membership_open(p_student,p_previous)
$$;
create function public.cueva_membership_cash_payment(
  p_operation uuid,p_student uuid,p_previous uuid,p_cents text,p_paid_on date
) returns uuid language sql security invoker set search_path='' as $$
  select cueva_private.membership_cash_payment(p_operation,p_student,p_previous,p_cents,p_paid_on)
$$;
create function public.cueva_membership_adjust_due(
  p_operation uuid,p_student uuid,p_period uuid,p_expected date,p_due date,p_reason text
) returns uuid language sql security invoker set search_path='' as $$
  select cueva_private.membership_adjust_due(p_operation,p_student,p_period,p_expected,p_due,p_reason)
$$;
revoke all on function
  cueva_private.membership_effective_due(bigint,date), cueva_private.membership_actor(uuid),
  cueva_private.membership_enabled(), cueva_private.membership_open(uuid,uuid),
  cueva_private.membership_cash_payment(uuid,uuid,uuid,text,date),
  cueva_private.membership_adjust_due(uuid,uuid,uuid,date,date,text),
  public.cueva_membership_open(uuid,uuid),
  public.cueva_membership_cash_payment(uuid,uuid,uuid,text,date),
  public.cueva_membership_adjust_due(uuid,uuid,uuid,date,date,text)
from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_open(uuid,uuid),
  cueva_private.membership_cash_payment(uuid,uuid,uuid,text,date),
  cueva_private.membership_adjust_due(uuid,uuid,uuid,date,date,text),
  public.cueva_membership_open(uuid,uuid),
  public.cueva_membership_cash_payment(uuid,uuid,uuid,text,date),
  public.cueva_membership_adjust_due(uuid,uuid,uuid,date,date,text)
to authenticated;


create or replace function cueva_private.membership_prepare_cycle(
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
    due_date := cueva_private.membership_effective_due(previous_event.event_no,previous_event.expires_on);
  end if;
  month_date := date_trunc('month',due_date::timestamp)::date;
  select p.* into price from public.cueva_prices p
    where p.effective_month<=date_trunc('month',today::timestamp)::date
    order by p.effective_month desc limit 1;
  if not found then raise exception 'Configurá un precio general' using errcode='P0001'; end if;
  new_id := gen_random_uuid();
  insert into public.cueva_periods(id,student_id,month,due_on,cents,price_id,actor,renewal_cycle)
    values(new_id,p_student,month_date,due_date,price.cents,price.id,actor_id,true);
  insert into cueva_private.membership_cycles(period_id,student_id,previous_period_id)
    values(new_id,p_student,p_expected_previous);
  return new_id;
end $$;

create or replace function cueva_private.membership_payment_event()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  cycle cueva_private.membership_cycles;
  last_event cueva_private.membership_cycle_events;
  previous_event cueva_private.membership_cycle_events;
  original_settlement cueva_private.membership_cycle_events;
  successor cueva_private.membership_cycles;
  effective_date date;
  dates record;
  previous_due date;
  previous_anchor smallint;
  restored_due date;
  restored_anchor smallint;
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

  if exists(select 1 from cueva_private.membership_cycles c
      left join lateral (select e.kind from cueva_private.membership_cycle_events e
        where e.period_id=c.period_id order by e.event_no desc limit 1) e on true
      where c.student_id=cycle.student_id and c.opened_at<cycle.opened_at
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
  previous_due := cueva_private.membership_effective_due(previous_event.event_no,previous_event.expires_on);
  previous_anchor := case when previous_due=previous_event.expires_on then previous_event.anchor_day
    else extract(day from previous_due)::smallint end;
  select * into dates from cueva_private.membership_cycle_dates(effective_date,previous_due,previous_anchor);
  restored_due := dates.expires_on;
  restored_anchor := dates.anchor_day;
  select c.* into successor from cueva_private.membership_cycles c where c.previous_period_id=new.period_id;
  if found then
    -- The successor used the settlement in effect when it opened. Restore
    -- only exactly equivalent coverage and preserve that successor untouched.
    select e.* into original_settlement from cueva_private.membership_cycle_events e
      where e.period_id=new.period_id and e.kind='settled' and e.recorded_at<=successor.opened_at
      order by e.event_no desc limit 1;
    if dates.starts_on is distinct from original_settlement.starts_on
      or dates.expires_on is distinct from original_settlement.expires_on
      or dates.anchor_day is distinct from original_settlement.anchor_day then
      insert into cueva_private.membership_cycle_events(period_id,kind,payment_id)
        values(new.period_id,'review_required',new.id);
      return new;
    end if;
    restored_due := cueva_private.membership_effective_due(original_settlement.event_no,original_settlement.expires_on);
    restored_anchor := case when restored_due=original_settlement.expires_on then original_settlement.anchor_day
      else extract(day from restored_due)::smallint end;
  end if;
  insert into cueva_private.membership_cycle_events(
    period_id,kind,payment_id,starts_on,expires_on,anchor_day
  ) values(new.period_id,'settled',new.id,dates.starts_on,restored_due,restored_anchor);
  return new;
end $$;

create or replace function cueva_private.receipt_check(
  p_student uuid, p_actor uuid, p_period uuid, p_id uuid, p_type text, p_size integer, p_hash text, p_recover boolean
) returns text language plpgsql stable security invoker set search_path = '' as $$
declare
  existing public.cueva_payment_receipts;
begin
  if p_student is null or not exists (
    select 1 from public.cueva_periods p
    where p.id = p_period and p.student_id = p_student
      and (p.renewal_cycle or p.month <= date_trunc('month', now() at time zone 'America/Argentina/Buenos_Aires')::date)
  ) then
    raise exception 'Período no disponible' using errcode = '42501';
  end if;
  if p_id is null or p_type is null or p_type not in ('image/jpeg','image/png','application/pdf')
    or p_size is null or p_size not between 1 and 10485760 or coalesce(p_hash,'') !~ '^[a-f0-9]{64}$' then
    raise exception 'Archivo inválido' using errcode = '22023';
  end if;
  select * into existing from public.cueva_payment_receipts where id = p_id;
  if found then
    if existing.period_id = p_period and existing.submitted_by = p_actor and existing.file_hash = p_hash
      and existing.media_type = p_type and existing.file_size = p_size then
      return 'submitted';
    end if;
    raise exception 'Operación ya utilizada' using errcode = '23505';
  end if;
  if cueva_private.receipt_balance(p_period) <= 0 then
    raise exception 'La cuota está saldada' using errcode = 'P0001';
  end if;
  select * into existing from public.cueva_payment_receipts where period_id = p_period and state = 'pending';
  if found then
    if p_recover and existing.submitted_by = p_actor and existing.media_type = p_type
      and existing.file_size = p_size and existing.file_hash = p_hash then
      return 'submitted';
    end if;
    raise exception 'Ya hay un comprobante pendiente' using errcode = '23505';
  end if;
  return 'eligible';
end;
$$;

create or replace function cueva_private.receipt_periods()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(p.month::text, jsonb_build_object(
    'id', p.id, 'receipts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'state', r.state, 'submitted_at', r.submitted_at,
        'resolved_at', r.resolved_at, 'rejection_reason', r.rejection_reason
      ) order by r.submitted_at desc, r.id)
      from public.cueva_payment_receipts r where r.period_id = p.id
    ), '[]'::jsonb)
  )), '{}'::jsonb)
  from public.cueva_periods p
  where p.student_id = (select cueva_private.receipt_student())
    and not p.renewal_cycle
    and p.month <= date_trunc('month', now() at time zone 'America/Argentina/Buenos_Aires')::date
$$;

create or replace function cueva_private.membership_snapshot()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  member_id uuid;
  member_active boolean;
  local_today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  current_month date := date_trunc('month', local_today::timestamp)::date;
  result jsonb;
begin
  if not cueva_private.ready_for_current_session() then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;

  select i.student_id, s.active into member_id, member_active
  from public.cueva_student_invitations i
  join public.cueva_profiles profile on profile.user_id = i.user_id
  join public.cueva_students s on s.id = i.student_id
  where i.user_id = auth.uid() and profile.role = 'alumno';

  if not found then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;

  with periods as (
    select p.month, p.due_on, p.cents, coalesce(sum(m.cents), 0) as paid,
      max(m.paid_on) as last_paid_on,
      coalesce(jsonb_agg(
        jsonb_build_object('paid_on', m.paid_on, 'cents', m.cents::text)
        order by m.paid_on desc, m.id
      ) filter (where m.id is not null), '[]'::jsonb) as payments
    from public.cueva_periods p
    left join public.cueva_payments m on m.period_id = p.id
      and not exists (select 1 from public.cueva_reversals r where r.payment_id = m.id)
    where p.student_id = member_id and not p.renewal_cycle and p.month <= current_month
    group by p.id
  ), entries as (
    select month, last_paid_on, jsonb_build_object(
      'month', month, 'due_on', due_on, 'cents', cents::text, 'paid', paid::text,
      'balance', (cents - paid)::text, 'payments', payments,
      'status', case when cents = paid then 'paid'
        when due_on < local_today then 'overdue' else 'pending' end
    ) as entry
    from periods
  )
  select jsonb_build_object(
    'active', member_active, 'last_paid_on', max(last_paid_on),
    'current', (select entry from entries where month = current_month),
    'history', coalesce(jsonb_agg(entry order by month desc)
      filter (where month < current_month), '[]'::jsonb)
  ) into result
  from entries;

  return result;
end;
$$;

commit;
