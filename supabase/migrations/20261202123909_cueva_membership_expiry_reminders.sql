begin;

-- Keep the existing worker's due_on boundary for claim, lease recovery and
-- retry. Renewal reminders expire at the end of their scheduled local day.
-- The separately stored membership date is used for the financial decision.
alter table public.cueva_notifications
  add column membership_due_on date,
  drop constraint cueva_notifications_reminder_days_check,
  add constraint cueva_notifications_reminder_days_check check (
    (membership_due_on is null and reminder_days in (5,1))
    or (membership_due_on is not null and reminder_days in (3,0,-1)
      and due_on = membership_due_on - reminder_days + 1)
  );
create unique index cueva_membership_reminder_identity
  on public.cueva_notifications(period_id,reminder_days) where membership_due_on is not null;
alter table public.cueva_notification_admin_alerts
  drop constraint cueva_notification_admin_alerts_reminder_days_check,
  add constraint cueva_notification_admin_alerts_reminder_days_check check (reminder_days in (5,1,3,0,-1));

create function cueva_private.membership_reminder_status(p_student uuid)
returns table (period_id uuid, expires_on date, balance bigint, pending_receipt boolean)
language sql stable security invoker set search_path='' as $$
  with decisions as (
    select c.period_id,c.previous_period_id,last.kind,last.starts_on,last.event_no,
      cueva_private.membership_effective_due(last.event_no,last.expires_on) as due,
      not exists(select 1 from cueva_private.membership_cycles successor
        where successor.previous_period_id=c.period_id) as latest
    from cueva_private.membership_cycles c
    left join lateral (select e.* from cueva_private.membership_cycle_events e
      where e.period_id=c.period_id order by e.event_no desc limit 1) last on true
    where c.student_id=p_student
  ), coverage as (
    select d.period_id,d.due from decisions d where d.kind='settled'
    order by d.starts_on desc,d.event_no desc limit 1
  )
  select c.period_id,c.due,coalesce(cueva_private.receipt_balance(q.period_id),0)::bigint,
    exists(select 1 from public.cueva_payment_receipts r
      where r.period_id=q.period_id and r.state='pending')
  from coverage c
  join public.cueva_students s on s.id=p_student and s.active
  join cueva_private.student_notice_recipients recipient on recipient.student_id=s.id
  left join decisions q on q.latest and q.kind is distinct from 'settled'
  where cueva_private.membership_enabled()
    and not exists(select 1 from public.cueva_periods p where p.student_id=s.id and not p.renewal_cycle)
    and not exists(select 1 from decisions d where d.kind='review_required'
      or (not d.latest and d.kind is distinct from 'settled'))
    and (q.period_id is null or q.previous_period_id=c.period_id)
$$;
revoke all on function cueva_private.membership_reminder_status(uuid) from public,anon,authenticated,service_role;

create function cueva_private.prepare_membership_reminders()
returns integer language plpgsql security definer set search_path='' as $$
declare
  local_day date;
  prepared integer;
begin
  if coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode='42501';
  end if;
  if not cueva_private.membership_enabled() then return 0; end if;
  perform pg_advisory_xact_lock(903004001);
  local_day := (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date;
  -- Close missed windows even when no worker ever claimed their deliveries.
  perform 1 from public.cueva_notifications n
  cross join lateral cueva_private.guard_notification_period(n.id)
  where n.membership_due_on is not null and n.status='pending' and n.due_on<=local_day;
  with candidates as (
    select coverage.period_id,coverage.expires_on,offsets.days,
      (local_day + settings.send_time) at time zone 'America/Argentina/Buenos_Aires' as scheduled_at
    from public.cueva_students s
    cross join lateral cueva_private.membership_reminder_status(s.id) coverage
    cross join (values (3::smallint),(0::smallint),(-1::smallint)) offsets(days)
    cross join public.cueva_notification_settings settings
    where settings.singleton and s.active and coverage.expires_on-offsets.days=local_day
      and not coverage.pending_receipt
  ), events as (
    insert into public.cueva_notifications as n(period_id,reminder_days,due_on,scheduled_at,membership_due_on)
    select c.period_id,c.days,local_day+1,c.scheduled_at,c.expires_on from candidates c
    on conflict (period_id,reminder_days) where membership_due_on is not null do update
      set due_on=excluded.due_on,scheduled_at=excluded.scheduled_at,membership_due_on=excluded.membership_due_on,
        status='pending',cancellation_reason=null
      where (n.status='pending' or n.cancellation_reason='renewal_due_changed')
        and n.membership_due_on is distinct from excluded.membership_due_on
        and not exists(select 1 from public.cueva_notification_deliveries d
          where d.notification_id=n.id and (
            d.status not in ('pending','cancelled') or d.provider_started_at is not null
            or exists(select 1 from public.cueva_notification_attempts a where a.delivery_id=d.id)
            or exists(select 1 from public.cueva_notification_inbox i where i.delivery_id=d.id)
            or exists(select 1 from public.cueva_notification_push_deliveries c
              where c.delivery_id=d.id and (c.provider_started_at is not null
                or exists(select 1 from public.cueva_notification_push_attempts a where a.push_delivery_id=c.id)))
          ))
    returning n.id,n.period_id,n.scheduled_at
  )
  insert into public.cueva_notification_deliveries as d(notification_id,channel,next_attempt_at)
  select e.id,channels.channel,e.scheduled_at
  from events e
  join public.cueva_periods p on p.id=e.period_id
  left join public.cueva_notification_preferences pref on pref.student_id=p.student_id
  cross join (values ('email'),('internal'),('push')) channels(channel)
  where channels.channel<>'push' or pref.push_enabled is distinct from false
  on conflict (notification_id,channel) do update
    set status='pending',next_attempt_at=excluded.next_attempt_at,attempt_count=0,last_attempt_at=null,last_error_code=null
    where (d.status='pending' and d.attempt_count=0) or d.last_error_code='renewal_due_changed';
  get diagnostics prepared=row_count;
  update public.cueva_notification_push_deliveries c
  set status='pending',attempt_count=0,next_attempt_at=n.scheduled_at,last_attempt_at=null,last_error_code=null
  from public.cueva_notifications n
  where c.notification_id=n.id and n.status='pending' and n.membership_due_on is not null
    and n.due_on=local_day+1 and c.status='cancelled'
    and c.last_error_code='push_notification_no_longer_pending'
    and not exists(select 1 from public.cueva_notification_push_attempts a where a.push_delivery_id=c.id);
  return prepared;
end $$;

create function public.cueva_prepare_membership_reminders()
returns integer language sql security invoker set search_path='' as $$
  select cueva_private.prepare_membership_reminders()
$$;

create function cueva_private.membership_reminder_context(p_notification uuid)
returns table(student_id uuid,student_name text,destination_email text,student_user_id uuid,period_month date,balance_cents text,expires_on date)
language plpgsql stable security definer set search_path='' as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode='42501';
  end if;
  return query
    select s.id,concat_ws(' ',s.first_name,s.last_name),null::text,r.user_id,p.month,coalesce(coverage.balance,0)::text,n.membership_due_on
    from public.cueva_notifications n
    join public.cueva_periods p on p.id=n.period_id and p.renewal_cycle
    join public.cueva_students s on s.id=p.student_id
    left join cueva_private.student_notice_recipients r on r.student_id=s.id
    left join lateral cueva_private.membership_reminder_status(s.id) coverage on true
    where n.id=p_notification and n.membership_due_on is not null;
end $$;

create function public.cueva_membership_reminder_context(p_notification uuid)
returns table(student_id uuid,student_name text,destination_email text,student_user_id uuid,period_month date,balance_cents text,expires_on date)
language sql stable security invoker set search_path='' as $$
  select * from cueva_private.membership_reminder_context(p_notification)
$$;
revoke all on function cueva_private.prepare_membership_reminders(),public.cueva_prepare_membership_reminders(),
  cueva_private.membership_reminder_context(uuid),public.cueva_membership_reminder_context(uuid)
  from public,anon,authenticated,service_role;
grant execute on function cueva_private.prepare_membership_reminders(),public.cueva_prepare_membership_reminders(),
  cueva_private.membership_reminder_context(uuid),public.cueva_membership_reminder_context(uuid)
  to service_role;

create function cueva_private.mark_membership_email_started(p_delivery_id uuid,p_lease_token uuid)
returns table(started boolean,balance_cents text,destination_email text)
language plpgsql security definer set search_path='' as $$
declare
  recipient text;
begin
  if coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(903004001);
  select case when u.id is not null then s.email end into recipient
  from public.cueva_notification_deliveries d
  join public.cueva_notifications n on n.id=d.notification_id and n.membership_due_on is not null
  join public.cueva_periods p on p.id=n.period_id
  join public.cueva_students s on s.id=p.student_id
  left join cueva_private.student_notice_recipients r on r.student_id=s.id
  left join auth.users u on u.id=r.user_id and u.email_confirmed_at is not null and lower(btrim(u.email))=s.email
  where d.id=p_delivery_id and d.channel='email'
  for share of s;
  if not found then return query select false,null::text,null::text; return; end if;
  return query select result.started,result.balance_cents,case when result.started then recipient end
  from cueva_private.mark_notification_delivery_started_with_balance(p_delivery_id,p_lease_token) result;
end $$;

create function public.cueva_mark_membership_email_started(p_delivery_id uuid,p_lease_token uuid)
returns table(started boolean,balance_cents text,destination_email text)
language sql security invoker set search_path='' as $$
  select * from cueva_private.mark_membership_email_started($1,$2)
$$;
revoke all on function cueva_private.mark_membership_email_started(uuid,uuid),
  public.cueva_mark_membership_email_started(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function cueva_private.mark_membership_email_started(uuid,uuid),
  public.cueva_mark_membership_email_started(uuid,uuid) to service_role;

create or replace function cueva_private.notifications_worker_snapshot()
returns table (
  period_id uuid,
  student_id uuid,
  student_name text,
  destination_email text,
  student_user_id uuid,
  period_month date,
  due_on date,
  amount_cents bigint,
  paid_cents bigint,
  balance_cents bigint,
  student_active boolean
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;

  return query
  select
    p.id,
    s.id,
    concat_ws(' ', s.first_name, s.last_name),
    s.email,
    case when profile.role = 'alumno' then invitation.user_id else null end,
    p.month,
    p.due_on,
    p.cents,
    coalesce(sum(payment.cents), 0)::bigint,
    (p.cents - coalesce(sum(payment.cents), 0))::bigint,
    s.active
  from public.cueva_periods p
  join public.cueva_students s on s.id = p.student_id
  left join public.cueva_payments payment
    on payment.period_id = p.id
    and not exists (
      select 1 from public.cueva_reversals reversal
      where reversal.payment_id = payment.id
    )
  left join public.cueva_student_invitations invitation
    on invitation.student_id = s.id
  left join public.cueva_profiles profile
    on profile.user_id = invitation.user_id and profile.role = 'alumno'
  where not p.renewal_cycle
  group by p.id, s.id, invitation.user_id, profile.role;
end;
$$;

create or replace function cueva_private.update_notification_schedule(p_send_time time without time zone)
returns time without time zone
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  previous_time time without time zone;
begin
  if actor is null
     or not cueva_private.ready_for_current_session()
     or not exists (
       select 1 from public.cueva_profiles
       where user_id = actor and role = 'admin'
     ) then
    raise exception 'Administrador y sesión habilitada requeridos' using errcode = '42501';
  end if;
  if p_send_time is null then
    raise exception 'Horario inválido' using errcode = '22023';
  end if;

  select send_time into previous_time
  from public.cueva_notification_settings
  where singleton = true
  for update;

  if not found then
    raise exception 'Configuración de notificaciones inexistente';
  end if;

  update public.cueva_notification_settings
  set send_time = p_send_time, updated_at = clock_timestamp(), updated_by = actor
  where singleton = true;

  update public.cueva_notifications notification
  set scheduled_at =
    ((case when notification.membership_due_on is null
      then notification.due_on - notification.reminder_days
      else notification.due_on - 1 end)::timestamp + p_send_time)
      at time zone 'America/Argentina/Buenos_Aires',
      updated_at = clock_timestamp()
  where notification.status = 'pending'
    and exists (
      select 1 from public.cueva_notification_deliveries delivery
      where delivery.notification_id = notification.id
        and delivery.status = 'pending'
        and delivery.attempt_count = 0
    );

  update public.cueva_notification_deliveries delivery
  set next_attempt_at = notification.scheduled_at,
      updated_at = clock_timestamp()
  from public.cueva_notifications notification
  where delivery.notification_id = notification.id
    and notification.status = 'pending'
    and delivery.status = 'pending'
    and delivery.attempt_count = 0;

  insert into public.cueva_notification_audit(actor_id, action, old_send_time, new_send_time)
  values (actor, 'schedule_changed', previous_time, p_send_time);

  return p_send_time;
end;
$$;

create or replace function cueva_private.guard_notification_period(p_notification_id uuid)
returns table (eligible boolean, balance_cents text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notification public.cueva_notifications%rowtype;
  v_period public.cueva_periods%rowtype;
  v_student_active boolean;
  v_balance bigint;
  v_now timestamptz;
  v_reason text;
  v_membership record;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;
  if p_notification_id is null then
    raise exception 'Notificación requerida' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(903004001);

  select notification.* into v_notification
  from public.cueva_notifications notification
  where notification.id = p_notification_id;
  if not found then
    return query select false, null::text, 'notification_missing'::text;
    return;
  end if;

  select period.* into v_period
  from public.cueva_periods period
  where period.id = v_notification.period_id
  for update;
  if not found then
    return query select false, null::text, 'period_missing'::text;
    return;
  end if;

  -- Keep the same parent-delivery -> notification lock order used by
  -- finalization. The advisory lock already excludes financial writes.
  perform delivery.id
  from public.cueva_notification_deliveries delivery
  where delivery.notification_id = p_notification_id
  order by delivery.id
  for update;

  select notification.* into v_notification
  from public.cueva_notifications notification
  where notification.id = p_notification_id
  for update;

  select student.active into v_student_active
  from public.cueva_students student
  where student.id = v_period.student_id;

  select v_period.cents - coalesce(sum(payment.cents), 0)::bigint
  into v_balance
  from public.cueva_payments payment
  where payment.period_id = v_period.id
    and not exists (
      select 1 from public.cueva_reversals reversal
      where reversal.payment_id = payment.id
    );

  v_now := clock_timestamp();
  if v_notification.status <> 'pending' then
    v_reason := 'notification_not_pending';
  elsif not coalesce(v_student_active, false) then
    v_reason := 'student_inactive';
  elsif v_notification.membership_due_on is not null then
    select * into v_membership from cueva_private.membership_reminder_status(v_period.student_id);
    v_balance := coalesce(v_membership.balance,0);
    if v_membership.period_id is distinct from v_period.id then
      v_reason := 'renewal_no_longer_due';
    elsif v_membership.expires_on is distinct from v_notification.membership_due_on then
      v_reason := 'renewal_due_changed';
    elsif v_notification.due_on <= (v_now at time zone 'America/Argentina/Buenos_Aires')::date then
      v_reason := 'due_date_passed';
    elsif v_membership.pending_receipt then
      -- Release only reservations that never reached a provider or the inbox.
      -- Actual attempts (including an in-flight push target) keep their leases.
      update public.cueva_notification_push_deliveries child
      set status='pending',attempt_count=attempt_count-1,last_attempt_at=null,
        lease_token=null,lease_expires_at=null,updated_at=v_now
      where child.notification_id=p_notification_id and child.status='processing'
        and child.provider_started_at is null;
      update public.cueva_notification_deliveries d
      set status='pending',attempt_count=attempt_count-1,last_attempt_at=null,
        lease_token=null,lease_expires_at=null,updated_at=v_now
      where d.notification_id=p_notification_id and d.status='processing'
        and d.provider_started_at is null
        and not exists(select 1 from public.cueva_notification_inbox i where i.delivery_id=d.id)
        and not exists(select 1 from public.cueva_notification_push_deliveries c where c.delivery_id=d.id
          and (c.provider_started_at is not null or exists(select 1 from public.cueva_notification_push_attempts a
            where a.push_delivery_id=c.id and a.attempted_at>=d.last_attempt_at)));
      return query select false,v_balance::text,'renewal_receipt_pending'::text;
      return;
    elsif v_notification.scheduled_at > v_now then
      return query select false, v_balance::text, 'scheduled_later'::text;
      return;
    end if;
  elsif v_period.renewal_cycle then
    v_reason := 'period_uses_renewal';
  elsif v_notification.due_on <= (v_now at time zone 'America/Argentina/Buenos_Aires')::date then
    v_reason := 'due_date_passed';
  elsif v_balance <= 0 then
    v_reason := 'balance_zero';
  end if;

  if v_reason is not null then
    if v_notification.status = 'pending' then
      update public.cueva_notifications
      set status = 'cancelled',
          cancellation_reason = v_reason,
          updated_at = v_now
      where id = p_notification_id and status = 'pending';

      -- Do not interrupt an external request that already crossed its
      -- provider-start boundary. Its result remains reconcilable.
      update public.cueva_notification_deliveries
      set status = 'cancelled',
          last_error_code = v_reason,
          lease_token = null,
          lease_expires_at = null,
          provider_started_at = null,
          updated_at = v_now
      where notification_id = p_notification_id
        and status in ('pending','processing')
        and provider_started_at is null;
    end if;
    return query select false, v_balance::text, v_reason;
    return;
  end if;

  return query select true, v_balance::text, null::text;
end;
$$;

create or replace function cueva_private.create_notification_inbox_guarded(
  p_delivery_id uuid,
  p_lease_token uuid,
  p_student_id uuid,
  p_user_id uuid,
  p_title text,
  p_body text,
  p_expected_balance_cents bigint
)
returns table (created boolean, balance_cents text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_delivery public.cueva_notification_deliveries%rowtype;
  v_notification_id uuid;
  v_membership_due date;
  v_guard record;
  v_inserted integer;
  v_now timestamptz;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;
  if p_delivery_id is null or p_lease_token is null or p_student_id is null or p_user_id is null
    or p_title is null or length(btrim(p_title)) not between 1 and 120
    or p_body is null or length(btrim(p_body)) not between 1 and 1000
    or p_expected_balance_cents is null or p_expected_balance_cents < 0 then
    raise exception 'Contenido o identidad de bandeja inválidos' using errcode = '22023';
  end if;

  select delivery.notification_id,n.membership_due_on into v_notification_id,v_membership_due
  from public.cueva_notification_deliveries delivery
  join public.cueva_notifications n on n.id=delivery.notification_id
  where delivery.id = p_delivery_id and delivery.channel = 'internal';
  if not found then
    return query select false, null::text, 'delivery_missing'::text;
    return;
  end if;

  select * into v_guard
  from cueva_private.guard_notification_period(v_notification_id);
  if not v_guard.eligible then
    return query select false, v_guard.balance_cents, v_guard.reason;
    return;
  end if;
  if v_membership_due is not null and not exists (
    select 1 from public.cueva_notifications n
    join public.cueva_periods p on p.id=n.period_id
    join cueva_private.student_notice_recipients r on r.student_id=p.student_id
    where n.id=v_notification_id and r.student_id=p_student_id and r.user_id=p_user_id
  ) then
    return query select false, v_guard.balance_cents, 'recipient_changed'::text;
    return;
  end if;
  if v_guard.balance_cents::bigint <> p_expected_balance_cents then
    return query select false, v_guard.balance_cents, 'balance_changed'::text;
    return;
  end if;

  select delivery.* into v_delivery
  from public.cueva_notification_deliveries delivery
  where delivery.id = p_delivery_id
  for update;
  v_now := clock_timestamp();
  if not found or v_delivery.status <> 'processing'
    or v_delivery.lease_token is distinct from p_lease_token
    or v_delivery.lease_expires_at <= v_now then
    return query select false, v_guard.balance_cents, 'lease_stale'::text;
    return;
  end if;

  insert into public.cueva_notification_inbox (
    delivery_id, notification_id, student_id, user_id, title, body
  ) values (
    p_delivery_id, v_notification_id, p_student_id, p_user_id, p_title, p_body
  ) on conflict (delivery_id) do nothing;
  get diagnostics v_inserted = row_count;

  -- Existing row means an earlier idempotent call already created this inbox
  -- item; do not replace its content or create a duplicate.
  return query select true, v_guard.balance_cents, null::text;
end;
$$;

create or replace function cueva_private.claim_notification_deliveries(
  p_batch_size integer default 25,
  p_lease_seconds integer default 300
)
returns table (
  delivery_id uuid,
  notification_id uuid,
  channel text,
  attempt_number smallint,
  lease_token uuid,
  lease_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_local_date date := (v_now at time zone 'America/Argentina/Buenos_Aires')::date;
  v_expired record;
begin
  if coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    ''
  ) <> 'service_role' then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;

  if p_batch_size is null or p_batch_size < 1 or p_batch_size > 100 then
    raise exception 'Tamaño de lote inválido' using errcode = '22023';
  end if;

  if p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 900 then
    raise exception 'Duración de reserva inválida' using errcode = '22023';
  end if;

  for v_expired in
    select
      delivery.id,
      delivery.notification_id,
      delivery.attempt_count,
      delivery.channel,
      delivery.provider_started_at,
      delivery.last_attempt_at,
      notification.due_on,
      notification.status as notification_status
    from public.cueva_notification_deliveries delivery
    join public.cueva_notifications notification
      on notification.id = delivery.notification_id
    where delivery.status = 'processing'
      and delivery.lease_expires_at <= v_now
    order by delivery.lease_expires_at, delivery.created_at
    for update of delivery skip locked
    limit p_batch_size
  loop
    if v_expired.attempt_count > 0 then
      insert into public.cueva_notification_attempts (
        delivery_id,
        attempt_number,
        attempted_at,
        outcome,
        error_code
      )
      values (
        v_expired.id,
        v_expired.attempt_count,
        coalesce(v_expired.last_attempt_at, v_now),
        case when v_expired.channel = 'email' and v_expired.provider_started_at is null then 'failed' else 'unknown' end,
        case
          when v_expired.channel = 'email' and v_expired.provider_started_at is not null then 'email_lease_expired_unknown'
          when v_expired.channel = 'email' then 'email_lease_expired_before_provider'
          else 'lease_expired'
        end
      )
      on conflict on constraint cueva_notification_attempts_delivery_id_attempt_number_key do nothing;
    end if;

    update public.cueva_notification_deliveries delivery
    set
      status = case
        -- An email that crossed the provider-start boundary is uncertain even
        -- if its logical notification was cancelled or its due date has passed.
        -- Keep it terminal-failed so support can reconcile a possible send.
        when v_expired.channel = 'email' and v_expired.provider_started_at is not null then 'failed'
        when v_expired.notification_status <> 'pending'
          or v_expired.due_on <= v_local_date then 'cancelled'
        when v_expired.attempt_count >= 5 then 'failed'
        else 'pending'
      end,
      next_attempt_at = case
        when v_expired.notification_status <> 'pending'
          or v_expired.due_on <= v_local_date
          or (v_expired.channel = 'email' and v_expired.provider_started_at is not null)
          or v_expired.attempt_count >= 5
          then delivery.next_attempt_at
        else v_now + make_interval(mins => case v_expired.attempt_count
          when 1 then 15
          when 2 then 30
          when 3 then 60
          else 180
        end)
      end,
      last_error_code = case
        when v_expired.channel = 'email' and v_expired.provider_started_at is not null then 'email_lease_expired_unknown'
        when v_expired.notification_status = 'cancelled' then 'notification_cancelled'
        when v_expired.notification_status = 'completed' then 'notification_completed'
        when v_expired.due_on <= v_local_date then 'lease_expired_after_due_date'
        when v_expired.channel = 'email' then 'email_lease_expired_before_provider'
        else 'lease_expired'
      end,
      lease_token = null,
      lease_expires_at = null,
      provider_started_at = null,
      updated_at = v_now
    where delivery.id = v_expired.id;

    -- Close the logical event only after every channel has reached a terminal state.
    update public.cueva_notifications notification
    set status = 'completed', updated_at = v_now
    where notification.id = v_expired.notification_id
      and notification.status = 'pending'
      and not exists (
        select 1
        from public.cueva_notification_deliveries remaining
        where remaining.notification_id = notification.id
          and remaining.status in ('pending', 'processing')
      );
  end loop;

  return query
  with candidates as (
    select delivery.id
    from public.cueva_notification_deliveries delivery
    join public.cueva_notifications notification
      on notification.id = delivery.notification_id
    where delivery.status = 'pending'
      and delivery.attempt_count < 5
      and delivery.next_attempt_at <= v_now
      and notification.status = 'pending'
      and notification.scheduled_at <= v_now
      and notification.due_on > v_local_date
      and (notification.membership_due_on is null or not exists (
        select 1
        from cueva_private.membership_cycles successor
        join public.cueva_payment_receipts receipt on receipt.period_id=successor.period_id
        where successor.previous_period_id=notification.period_id and receipt.state='pending'
      ))
    order by delivery.next_attempt_at, delivery.created_at, delivery.id
    for update of delivery skip locked
    limit p_batch_size
  ),
  claimed as (
    update public.cueva_notification_deliveries delivery
    set
      status = 'processing',
      attempt_count = delivery.attempt_count + 1,
      last_attempt_at = v_now,
      lease_token = gen_random_uuid(),
      lease_expires_at = v_now + make_interval(secs => p_lease_seconds),
      provider_started_at = null,
      updated_at = v_now
    from candidates
    where delivery.id = candidates.id
    returning
      delivery.id,
      delivery.notification_id,
      delivery.channel,
      delivery.attempt_count,
      delivery.lease_token,
      delivery.lease_expires_at
  )
  select
    claimed.id,
    claimed.notification_id,
    claimed.channel,
    claimed.attempt_count,
    claimed.lease_token,
    claimed.lease_expires_at
  from claimed;
end;
$$;

commit;
