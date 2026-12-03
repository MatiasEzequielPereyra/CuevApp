begin;

-- The original deadline history is retained. These fields audit the date
-- replaced on an already open first period without changing its month or amount.
alter table cueva_private.membership_first_due_versions
  add column period_id uuid references public.cueva_periods(id),
  add column previous_due date,
  add check ((period_id is null) = (previous_due is null));


create or replace function cueva_private.membership_legacy_period_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if (old.renewal_cycle and new.due_on is distinct from old.due_on and not exists(
        select 1 from (select v.period_id,v.previous_due,v.due_on
          from cueva_private.membership_first_due_versions v
          where v.student_id=old.student_id order by v.revision desc limit 1) last
        where last.period_id=old.id and last.previous_due=old.due_on and last.due_on=new.due_on
          and cueva_private.billing_admin() is true
          and not exists(select 1 from public.cueva_payments m where m.period_id=old.id)
      ))
      or (old.renewal_cycle is distinct from new.renewal_cycle and (
        old.renewal_cycle
        or new.due_on is distinct from old.due_on
        or not exists(select 1 from cueva_private.membership_legacy_adoptions a
          where a.period_id=old.id and a.student_id=old.student_id)
      )) then
      raise exception 'Usá la operación de membresía correspondiente' using errcode='P0001';
    end if;
  elsif not new.renewal_cycle and exists (
    select 1 from cueva_private.membership_cycles c where c.student_id=new.student_id
  ) then
    raise exception 'La cuota de este alumno se abre por renovación' using errcode='P0001';
  end if;
  return new;
end $$;

create or replace function cueva_private.membership_set_first_due(
  p_operation uuid,p_student uuid,p_expected integer,p_due date,p_reason text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid := auth.uid();
  note text := btrim(p_reason);
  saved cueva_private.membership_first_due_versions;
  opened public.cueva_periods;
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
  select p.* into opened from cueva_private.membership_cycles c
    join public.cueva_periods p on p.id=c.period_id
    where c.student_id=p_student and c.previous_period_id is null for update of p;
  if exists(select 1 from public.cueva_periods p
      where p.student_id=p_student and p.id is distinct from opened.id)
    or exists(select 1 from public.cueva_payments m where m.period_id=opened.id) then
    raise exception 'La primera cuota ya tiene pagos o historial posterior. Actualizá Vencimientos.' using errcode='P0001';
  end if;
  select * into saved from cueva_private.membership_first_due_versions
    where student_id=p_student order by revision desc limit 1;
  if p_expected<>coalesce(saved.revision,0) or saved.due_on=p_due then
    raise exception 'Revisá la fecha vigente antes de guardarla' using errcode='P0001';
  end if;
  insert into cueva_private.membership_first_due_versions(
    student_id,revision,due_on,reason,operation_id,actor,period_id,previous_due
  ) values(p_student,p_expected+1,p_due,note,p_operation,actor_id,opened.id,opened.due_on);
  if opened.id is not null and opened.due_on is distinct from p_due then
    update public.cueva_periods set due_on=p_due where id=opened.id;
  end if;
  return p_operation;
end $$;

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
  first_due_editable boolean;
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

  if not needs_review and (latest.period_id is null or
    (latest.previous_period_id is null and not exists (
      select 1 from cueva_private.membership_cycle_events e where e.period_id=latest.period_id and e.kind='settled'
    ))) then
    select * into first_due from cueva_private.membership_first_due_versions
      where student_id=target order by revision desc limit 1;
    first_due_editable:=not exists(select 1 from public.cueva_payments m where m.period_id=latest.period_id);
  end if;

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
      'reason',v.reason,'actor',v.actor,'recorded_at',v.recorded_at,'previous_due',v.previous_due) order by v.revision desc),'[]'::jsonb)
    into first_due_history from (select * from cueva_private.membership_first_due_versions
      where student_id=target order by revision desc limit 50) v;
  end if;

  return jsonb_build_object('state',case when active_student then state else 'inactive' end,
    'enabled',cueva_private.membership_enabled(),
    'active',active_student,'today',today,'price',amount::text,'due_on',due,
    'first_due_revision',case when first_due_editable and cueva_private.billing_admin() then coalesce(first_due.revision,0) end,
    'first_due_on',first_due.due_on,'first_due_history',first_due_history,
    'period_id',quota.id,'expected_previous',offer_previous,
    'balance',case when quota.id is not null then cueva_private.receipt_balance(quota.id)::text end,
    'covered_period_id',covered.period_id,'expires_on',covered.expires_on,
    'days_remaining',covered.expires_on-today,'history',history,'receipts',coalesce(receipts,'[]'::jsonb));
end $$;

create function cueva_private.membership_due_candidates()
returns table(student_id uuid, due_on date, kind text)
language sql stable security invoker set search_path='' as $$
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
  select c.student_id,c.expires_on,'membership' from coverage c
    where c.expires_on is not null and not coalesce(c.needs_review,false)
  union all
  select s.id,v.due_on,'first_due' from public.cueva_students s
    join lateral (select d.due_on from cueva_private.membership_first_due_versions d
      where d.student_id=s.id order by d.revision desc limit 1) v on true
    left join coverage c on c.student_id=s.id
    where s.active and c.expires_on is null and not coalesce(c.needs_review,false)
      and not exists(select 1 from public.cueva_periods p where p.student_id=s.id and not p.renewal_cycle)
      and not exists(select 1 from cueva_private.membership_cycles cycle
        where cycle.student_id=s.id and (cycle.previous_period_id is not null or exists (
          select 1 from cueva_private.membership_cycle_events e where e.period_id=cycle.period_id and e.kind='settled'
        )))
$$;
revoke all on function cueva_private.membership_due_candidates() from public,anon,authenticated,service_role;

create or replace function cueva_private.membership_overview()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  metrics jsonb;
begin
  if cueva_private.billing_admin() is not true then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if not exists(select 1 from cueva_private.membership_rollout r where r.singleton and r.enabled) then return null; end if;
  select jsonb_build_object(
    'current',count(*) filter(where d.kind='membership' and d.due_on>today+3),
    'expiring',count(*) filter(where d.due_on between today and today+3),
    'overdue',count(*) filter(where d.kind='membership' and d.due_on<today)
  ) into metrics from cueva_private.membership_due_candidates() d;
  return metrics;
end $$;

create function cueva_private.membership_upcoming_dues()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  today date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  upcoming jsonb;
begin
  if cueva_private.billing_admin() is not true then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if not exists(select 1 from cueva_private.membership_rollout r where r.singleton and r.enabled) then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'first_name',s.first_name,
    'last_name',s.last_name,'due_on',d.due_on,'kind',d.kind)
    order by d.due_on,s.last_name,s.first_name,s.id),'[]'::jsonb)
    into upcoming from cueva_private.membership_due_candidates() d join public.cueva_students s on s.id=d.student_id
    where d.due_on between today and today+3;
  return upcoming;
end $$;

create function public.cueva_membership_upcoming_dues()
returns jsonb language sql stable security invoker set search_path='' as $$
  select cueva_private.membership_upcoming_dues()
$$;
revoke all on function cueva_private.membership_upcoming_dues(),public.cueva_membership_upcoming_dues()
  from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_upcoming_dues(),public.cueva_membership_upcoming_dues()
  to authenticated;

commit;
