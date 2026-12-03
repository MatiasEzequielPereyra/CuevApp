begin;

create table cueva_private.membership_first_due_versions (
  student_id uuid not null references public.cueva_students(id),
  revision integer not null check (revision > 0),
  due_on date not null check (due_on between date '1900-01-01' and date '2100-12-31'),
  reason text not null check (char_length(reason) between 3 and 300),
  operation_id uuid not null unique,
  actor uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (student_id, revision)
);
alter table cueva_private.membership_first_due_versions enable row level security;
revoke all on cueva_private.membership_first_due_versions from public,anon,authenticated,service_role;

create function cueva_private.membership_set_first_due(
  p_operation uuid,p_student uuid,p_expected integer,p_due date,p_reason text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid := auth.uid();
  note text := btrim(p_reason);
  saved cueva_private.membership_first_due_versions;
begin
  if cueva_private.billing_admin() is not true then
    raise exception 'Acceso restringido' using errcode='42501';
  end if;
  if p_operation is null or p_student is null or p_expected is null or p_expected < 0
    or p_due is null or p_due not between date '1900-01-01' and date '2100-12-31'
    or coalesce(length(note),0) not between 3 and 300 then
    raise exception 'Revisá la fecha y el motivo' using errcode='22023';
  end if;
  -- Share the lock and student row with first-cycle preparation and adoption.
  perform pg_advisory_xact_lock(903004001);
  if not cueva_private.membership_enabled() then
    raise exception 'Renovación no habilitada' using errcode='P0001';
  end if;
  select * into saved from cueva_private.membership_first_due_versions where operation_id=p_operation;
  if found then
    if saved.student_id=p_student and saved.actor=actor_id and saved.revision-1=p_expected
      and saved.due_on=p_due and saved.reason=note then return p_operation; end if;
    raise exception 'Operación reutilizada con datos diferentes' using errcode='23505';
  end if;

  perform 1 from public.cueva_students where id=p_student and active for update;
  if not found then raise exception 'Alumno no disponible' using errcode='42501'; end if;
  if exists(select 1 from public.cueva_periods where student_id=p_student) then
    raise exception 'La primera cuota ya existe. Actualizá Vencimientos.' using errcode='P0001';
  end if;
  select * into saved from cueva_private.membership_first_due_versions
    where student_id=p_student order by revision desc limit 1;
  if p_expected<>coalesce(saved.revision,0) or saved.due_on=p_due then
    raise exception 'Revisá la fecha vigente antes de guardarla' using errcode='P0001';
  end if;
  insert into cueva_private.membership_first_due_versions(student_id,revision,due_on,reason,operation_id,actor)
    values(p_student,p_expected+1,p_due,note,p_operation,actor_id);
  return p_operation;
end $$;

create function public.cueva_membership_set_first_due(
  p_operation uuid,p_student uuid,p_expected integer,p_due date,p_reason text
) returns uuid language sql security invoker set search_path='' as $$
  select cueva_private.membership_set_first_due($1,$2,$3,$4,$5)
$$;
revoke all on function cueva_private.membership_set_first_due(uuid,uuid,integer,date,text),
  public.cueva_membership_set_first_due(uuid,uuid,integer,date,text) from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_set_first_due(uuid,uuid,integer,date,text),
  public.cueva_membership_set_first_due(uuid,uuid,integer,date,text) to authenticated;

create or replace function cueva_private.membership_cycle_snapshot(p_student uuid)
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
  first_due cueva_private.membership_first_due_versions;
  first_due_history jsonb;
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
    if latest.period_id is null and not needs_review then
      select * into first_due from cueva_private.membership_first_due_versions
        where student_id=target order by revision desc limit 1;
    end if;
    due:=coalesce(covered.expires_on,first_due.due_on,today);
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
    if coalesce(cueva_private.billing_admin(),false) then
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

  if cueva_private.billing_admin() is true then
    select coalesce(jsonb_agg(jsonb_build_object('revision',v.revision,'due_on',v.due_on,
      'reason',v.reason,'actor',v.actor,'recorded_at',v.recorded_at) order by v.revision desc),'[]'::jsonb)
    into first_due_history from (select * from cueva_private.membership_first_due_versions
      where student_id=target order by revision desc limit 50) v;
  end if;

  return jsonb_build_object('state',case when active_student then state else 'inactive' end,
    'enabled',cueva_private.membership_enabled(),
    'active',active_student,'today',today,'price',amount::text,'due_on',due,
    'first_due_revision',case when cueva_private.billing_admin() then coalesce(first_due.revision,0) end,
    'first_due_on',first_due.due_on,'first_due_history',first_due_history,
    'period_id',quota.id,'expected_previous',offer_previous,
    'balance',case when quota.id is not null then cueva_private.receipt_balance(quota.id)::text end,
    'covered_period_id',covered.period_id,'expires_on',covered.expires_on,
    'days_remaining',covered.expires_on-today,'history',history,'receipts',coalesce(receipts,'[]'::jsonb));
end $$;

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
    select v.due_on into due_date from cueva_private.membership_first_due_versions v
      where v.student_id=p_student order by v.revision desc limit 1;
    due_date := coalesce(due_date,today);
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

commit;
