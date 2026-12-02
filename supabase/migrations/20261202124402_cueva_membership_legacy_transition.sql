begin;

-- Never recalculate obligations in bulk. Only an explicit, audited adoption of
-- an unambiguous settled legacy period can seed a renewal chain.
create table cueva_private.membership_legacy_adoptions (
  operation_id uuid primary key,
  period_id uuid not null unique,
  student_id uuid not null,
  actor uuid not null references auth.users(id),
  evidence jsonb not null,
  adopted_at timestamptz not null default clock_timestamp(),
  foreign key(period_id,student_id) references cueva_private.membership_cycles(period_id,student_id)
);
alter table cueva_private.membership_legacy_adoptions enable row level security;
revoke all on cueva_private.membership_legacy_adoptions from public,anon,authenticated,service_role;

create function cueva_private.membership_legacy_evidence(p_student uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  student public.cueva_students;
  quota public.cueva_periods;
  payment public.cueva_payments;
  local_day date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  schedule smallint;
  periods integer;
  paid numeric;
  ambiguous_payment boolean;
  ledger jsonb;
  dates record;
begin
  select * into student from public.cueva_students where id=p_student;
  if not found then raise exception 'Ficha inexistente' using errcode='22023'; end if;
  if not student.active then return jsonb_build_object('state','inactive'); end if;
  if exists(select 1 from cueva_private.membership_cycles c where c.student_id=p_student) then
    return jsonb_build_object('state','enrolled');
  end if;
  select count(*) into periods from public.cueva_periods p where p.student_id=p_student;
  if periods=0 then return jsonb_build_object('state','no_period'); end if;
  if exists(select 1 from public.cueva_payment_receipts r where r.student_id=p_student and r.state='pending') then
    return jsonb_build_object('state','pending_receipt');
  end if;
  if exists(select 1 from public.cueva_reversals r join public.cueva_payments m on m.id=r.payment_id
    join public.cueva_periods p on p.id=m.period_id where p.student_id=p_student) then
    return jsonb_build_object('state','reversed');
  end if;
  if periods<>1 then return jsonb_build_object('state','multiple_periods'); end if;
  select * into quota from public.cueva_periods p where p.student_id=p_student;
  select d.due_day into schedule from public.cueva_due_schedules d
  where d.student_id=p_student and d.effective_month<=quota.month
  order by d.effective_month desc,d.recorded_at desc,d.id desc limit 1;
  if exists(select 1 from public.cueva_due_date_audit a
    where a.student_id=p_student and a.effective_month<=quota.month)
    or quota.due_on is distinct from cueva_private.monthly_due_date(schedule,quota.month) then
    return jsonb_build_object('state','adjusted_due');
  end if;
  select sum(m.cents),bool_or(m.paid_on>local_day or m.paid_on<student.joined_on),
    jsonb_agg(jsonb_build_object('id',m.id,'cents',m.cents::text,'paid_on',m.paid_on)
      order by m.paid_on,m.recorded_at,m.id)
    into paid,ambiguous_payment,ledger from public.cueva_payments m where m.period_id=quota.id;
  if paid is null then return jsonb_build_object('state','unpaid'); end if;
  if paid<>quota.cents then return jsonb_build_object('state','unsettled_balance'); end if;
  if ambiguous_payment or quota.month>local_day then return jsonb_build_object('state','ambiguous_date'); end if;
  select * into payment from public.cueva_payments m where m.period_id=quota.id
  order by m.paid_on desc,m.recorded_at desc,m.id desc limit 1;
  select * into dates from cueva_private.membership_cycle_dates(payment.paid_on,null,null);
  return jsonb_build_object('state','adoptable','period_id',quota.id,'payment_id',payment.id,
    'legacy_due',quota.due_on,'price_id',quota.price_id,'cents',quota.cents::text,
    'starts_on',dates.starts_on,'expires_on',dates.expires_on,'anchor_day',dates.anchor_day,'payments',ledger);
end $$;
revoke all on function cueva_private.membership_legacy_evidence(uuid)
  from public,anon,authenticated,service_role;

create function cueva_private.membership_legacy_preview(p_student uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare evidence jsonb;
begin
  if not cueva_private.billing_admin() then raise exception 'Acceso restringido' using errcode='42501'; end if;
  evidence:=cueva_private.membership_legacy_evidence(p_student);
  if evidence->>'state'<>'adoptable' then return evidence; end if;
  return jsonb_build_object('state',evidence->>'state','period_id',evidence->>'period_id',
    'paid_on',evidence->>'starts_on','expires_on',evidence->>'expires_on',
    'fingerprint',md5(evidence::text),'enabled',cueva_private.membership_enabled());
end $$;

create or replace function cueva_private.membership_legacy_period_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if (old.renewal_cycle and new.due_on is distinct from old.due_on)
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

create function cueva_private.membership_adopt_legacy(p_operation uuid,p_student uuid,p_period uuid,p_fingerprint text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  preview jsonb;
  prior cueva_private.membership_legacy_adoptions;
begin
  if not cueva_private.billing_admin() then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if p_operation is null or p_student is null or p_period is null or coalesce(p_fingerprint,'') !~ '^[a-f0-9]{32}$' then
    raise exception 'Identificación o evidencia inválida' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(903004001);
  select * into prior from cueva_private.membership_legacy_adoptions where operation_id=p_operation;
  if found then
    if prior.actor=actor and prior.student_id=p_student and prior.period_id=p_period
      and md5(prior.evidence::text)=p_fingerprint then return p_operation; end if;
    raise exception 'Clave de operación reutilizada con otros datos' using errcode='P0001';
  end if;
  if not cueva_private.membership_enabled() then raise exception 'Renovación no habilitada' using errcode='P0001'; end if;
  perform 1 from public.cueva_students s where s.id=p_student for update;
  preview:=cueva_private.membership_legacy_evidence(p_student);
  if preview->>'state'<>'adoptable' or (preview->>'period_id')::uuid is distinct from p_period
    or md5(preview::text) is distinct from p_fingerprint then
    raise exception 'El historial requiere conciliación o cambió. Volvé a consultar la ficha.' using errcode='P0001';
  end if;
  insert into cueva_private.membership_cycles(period_id,student_id) values(p_period,p_student);
  insert into cueva_private.membership_cycle_events(period_id,kind,payment_id,starts_on,expires_on,anchor_day)
  values(p_period,'settled',(preview->>'payment_id')::uuid,(preview->>'starts_on')::date,
    (preview->>'expires_on')::date,(preview->>'anchor_day')::smallint);
  insert into cueva_private.membership_legacy_adoptions(operation_id,period_id,student_id,actor,evidence)
  values(p_operation,p_period,p_student,actor,preview);
  update public.cueva_periods set renewal_cycle=true where id=p_period and student_id=p_student;
  return p_operation;
end $$;

create function public.cueva_membership_legacy_preview(p_student uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select cueva_private.membership_legacy_preview(p_student)
$$;
create function public.cueva_membership_adopt_legacy(p_operation uuid,p_student uuid,p_period uuid,p_fingerprint text)
returns uuid language sql security invoker set search_path='' as $$
  select cueva_private.membership_adopt_legacy(p_operation,p_student,p_period,p_fingerprint)
$$;
revoke all on function cueva_private.membership_legacy_preview(uuid),public.cueva_membership_legacy_preview(uuid),
  cueva_private.membership_adopt_legacy(uuid,uuid,uuid,text),public.cueva_membership_adopt_legacy(uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function cueva_private.membership_legacy_preview(uuid),public.cueva_membership_legacy_preview(uuid),
  cueva_private.membership_adopt_legacy(uuid,uuid,uuid,text),public.cueva_membership_adopt_legacy(uuid,uuid,uuid,text)
  to authenticated;

commit;
