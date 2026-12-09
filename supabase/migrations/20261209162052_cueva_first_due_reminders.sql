begin;

-- A first deadline can exist without a billing period. Keep its delivery
-- ledger separate from financial rows while reusing the existing channels.
alter table public.cueva_notifications
  alter column period_id drop not null,
  add column first_due_student_id uuid references public.cueva_students(id) on delete restrict,
  add constraint cueva_notification_first_due_source check (
    (period_id is not null and first_due_student_id is null)
    or (period_id is null and first_due_student_id is not null and membership_due_on is null and reminder_days=1)
  );
create unique index cueva_notification_first_due_identity
  on public.cueva_notifications(first_due_student_id,due_on) where first_due_student_id is not null;

create table cueva_private.first_due_reminder_rollout (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  only_student_id uuid references public.cueva_students(id) on delete set null,
  allow_all boolean not null default false,
  check (not allow_all or only_student_id is null)
);
insert into cueva_private.first_due_reminder_rollout default values;
alter table cueva_private.first_due_reminder_rollout enable row level security;
revoke all on cueva_private.first_due_reminder_rollout from public,anon,authenticated,service_role;

create function cueva_private.first_due_reminder_enabled(p_student uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists (select 1 from cueva_private.first_due_reminder_rollout r
    where r.singleton and r.enabled and (r.allow_all or r.only_student_id=p_student))
    and cueva_private.membership_enabled()
$$;

create function cueva_private.first_due_reminder_state()
returns table(student_id uuid,due_on date,user_id uuid,pending_receipt boolean)
language sql stable security invoker set search_path='' as $$
  select d.student_id,d.due_on,r.user_id,exists (
    select 1 from public.cueva_payment_receipts receipt
    where receipt.period_id=c.period_id and receipt.state='pending'
  )
  from cueva_private.membership_due_candidates() d
  join cueva_private.student_notice_recipients r on r.student_id=d.student_id
  left join cueva_private.membership_cycles c on c.student_id=d.student_id and c.previous_period_id is null
  where d.kind='first_due' and (c.period_id is null or cueva_private.receipt_balance(c.period_id)>0)
$$;

create function cueva_private.prepare_first_due_reminders()
returns integer language plpgsql security definer set search_path='' as $$
declare
  local_day date;
  prepared integer;
begin
  if coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(903004001);
  local_day := (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date;
  perform 1 from public.cueva_notifications n
    cross join lateral cueva_private.guard_notification_period(n.id)
    where n.first_due_student_id is not null and n.status='pending' and n.due_on<=local_day;
  if not cueva_private.membership_enabled() or not exists (
    select 1 from cueva_private.first_due_reminder_rollout r
    where r.singleton and r.enabled and (r.allow_all or r.only_student_id is not null)
  ) then return 0; end if;

  with inserted as (
    insert into public.cueva_notifications(first_due_student_id,reminder_days,due_on,scheduled_at)
    select candidate.student_id,1,candidate.due_on,
      (local_day+settings.send_time) at time zone 'America/Argentina/Buenos_Aires'
    from cueva_private.first_due_reminder_state() candidate
    cross join public.cueva_notification_settings settings
    where settings.singleton and candidate.due_on=local_day+1 and not candidate.pending_receipt
      and cueva_private.first_due_reminder_enabled(candidate.student_id)
    on conflict (first_due_student_id,due_on) where first_due_student_id is not null do nothing
    returning id,first_due_student_id,scheduled_at
  ), events as (
    select id,first_due_student_id,scheduled_at from inserted
    union all
    select n.id,n.first_due_student_id,n.scheduled_at from public.cueva_notifications n
      where n.first_due_student_id is not null and n.due_on=local_day+1 and n.status='pending'
        and cueva_private.first_due_reminder_enabled(n.first_due_student_id)
  )
  insert into public.cueva_notification_deliveries(notification_id,channel,next_attempt_at)
  select e.id,channels.channel,e.scheduled_at
  from events e
  cross join (values ('email'),('internal'),('push')) channels(channel)
  where channels.channel<>'push' or (
    exists(select 1 from public.cueva_notification_preferences pref
      where pref.student_id=e.first_due_student_id and pref.push_enabled)
    and exists(select 1 from public.cueva_push_subscriptions sub where sub.student_id=e.first_due_student_id
      and sub.revoked_at is null and (sub.expires_at is null or sub.expires_at>clock_timestamp()))
  ) on conflict (notification_id,channel) do nothing;
  get diagnostics prepared=row_count;
  return prepared;
end $$;

create function public.cueva_prepare_first_due_reminders()
returns integer language sql security invoker set search_path='' as $$
  select cueva_private.prepare_first_due_reminders()
$$;

create function cueva_private.first_due_reminder_context(p_notification uuid)
returns table(student_id uuid,student_name text,student_user_id uuid)
language plpgsql stable security definer set search_path='' as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode='42501';
  end if;
  return query select s.id,concat_ws(' ',s.first_name,s.last_name),r.user_id
    from public.cueva_notifications n
    join public.cueva_students s on s.id=n.first_due_student_id
    left join cueva_private.student_notice_recipients r on r.student_id=s.id
    where n.id=p_notification;
end $$;

create function public.cueva_first_due_reminder_context(p_notification uuid)
returns table(student_id uuid,student_name text,student_user_id uuid)
language sql stable security invoker set search_path='' as $$
  select * from cueva_private.first_due_reminder_context($1)
$$;

revoke all on function cueva_private.first_due_reminder_enabled(uuid),cueva_private.first_due_reminder_state(),
  cueva_private.prepare_first_due_reminders(),public.cueva_prepare_first_due_reminders(),
  cueva_private.first_due_reminder_context(uuid),public.cueva_first_due_reminder_context(uuid)
  from public,anon,authenticated,service_role;
grant execute on function cueva_private.prepare_first_due_reminders(),public.cueva_prepare_first_due_reminders(),
  cueva_private.first_due_reminder_context(uuid),public.cueva_first_due_reminder_context(uuid) to service_role;

-- Keep existing leases, retries and alert contracts. Resolve first deadlines
-- by student rather than by a fabricated financial period.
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
  v_first_due record;
  v_first_schedule timestamptz;
  v_defer_reason text;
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

  if v_notification.period_id is not null then
    select period.* into v_period from public.cueva_periods period
    where period.id=v_notification.period_id for update;
    if not found then
      return query select false, null::text, 'period_missing'::text;
      return;
    end if;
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
  where student.id = coalesce(v_notification.first_due_student_id,v_period.student_id);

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
  elsif v_notification.first_due_student_id is not null then
    v_balance := 0;
    if v_notification.due_on <> (v_now at time zone 'America/Argentina/Buenos_Aires')::date+1 then
      v_reason := 'due_date_passed';
    elsif not cueva_private.first_due_reminder_enabled(v_notification.first_due_student_id) then
      v_defer_reason := 'first_due_disabled';
    else
      select * into v_first_due from cueva_private.first_due_reminder_state() status
        where status.student_id=v_notification.first_due_student_id;
      select (v_notification.due_on-1+settings.send_time) at time zone 'America/Argentina/Buenos_Aires'
        into v_first_schedule from public.cueva_notification_settings settings where settings.singleton;
      if v_first_due.student_id is null then
        v_reason := 'first_due_no_longer_unpaid';
      elsif v_first_due.due_on <> v_notification.due_on then
        v_defer_reason := 'first_due_changed';
      elsif v_first_due.pending_receipt then
        v_defer_reason := 'first_due_receipt_pending';
      elsif v_first_schedule is null or v_first_schedule > v_now then
        v_defer_reason := 'scheduled_later';
      end if;
    end if;
    if v_defer_reason is not null then
      -- A receipt can be rejected and the original deadline restored while
      -- the D-1 window is still open. Release only reservations that have
      -- not crossed a provider or inbox boundary, without consuming attempts.
      update public.cueva_notification_push_deliveries child
      set status='pending',attempt_count=attempt_count-1,last_attempt_at=null,
        next_attempt_at=greatest(child.next_attempt_at,v_now+interval '5 minutes'),
        lease_token=null,lease_expires_at=null,updated_at=v_now
      where child.notification_id=p_notification_id and child.status='processing'
        and child.provider_started_at is null;
      update public.cueva_notification_deliveries d
      set status='pending',attempt_count=attempt_count-1,last_attempt_at=null,
        next_attempt_at=greatest(d.next_attempt_at,v_now+interval '5 minutes',v_first_schedule),
        lease_token=null,lease_expires_at=null,updated_at=v_now
      where d.notification_id=p_notification_id and d.status='processing'
        and d.provider_started_at is null
        and not exists(select 1 from public.cueva_notification_inbox i where i.delivery_id=d.id)
        and not exists(select 1 from public.cueva_notification_push_deliveries c where c.delivery_id=d.id
          and (c.provider_started_at is not null or exists(select 1 from public.cueva_notification_push_attempts a
            where a.push_delivery_id=c.id and a.attempted_at>=d.last_attempt_at)));
      return query select false,v_balance::text,v_defer_reason;
      return;
    end if;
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
      and (notification.first_due_student_id is null or
        cueva_private.first_due_reminder_enabled(notification.first_due_student_id))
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

create or replace function cueva_private.mark_membership_email_started(p_delivery_id uuid,p_lease_token uuid)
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
  join public.cueva_notifications n on n.id=d.notification_id
    and (n.membership_due_on is not null or n.first_due_student_id is not null)
  left join public.cueva_periods p on p.id=n.period_id
  join public.cueva_students s on s.id=coalesce(n.first_due_student_id,p.student_id)
  left join cueva_private.student_notice_recipients r on r.student_id=s.id
  left join auth.users u on u.id=r.user_id and u.email_confirmed_at is not null and lower(btrim(u.email))=s.email
  where d.id=p_delivery_id and d.channel='email'
  for share of s;
  if not found then return query select false,null::text,null::text; return; end if;
  return query select result.started,result.balance_cents,case when result.started then recipient end
  from cueva_private.mark_notification_delivery_started_with_balance(p_delivery_id,p_lease_token) result;
end $$;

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
  v_requires_current_recipient boolean;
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

  select delivery.notification_id,(n.membership_due_on is not null or n.first_due_student_id is not null)
    into v_notification_id,v_requires_current_recipient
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
  if v_requires_current_recipient and not exists (
    select 1 from public.cueva_notifications n
    left join public.cueva_periods p on p.id=n.period_id
    join cueva_private.student_notice_recipients r on r.student_id=coalesce(n.first_due_student_id,p.student_id)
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

create or replace function cueva_private.validate_notification_inbox()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.student_notice_id is not null then
    if exists (
      select 1 from cueva_private.student_notices n
      join cueva_private.student_notice_recipients r on r.student_id=new.student_id and r.user_id=new.user_id
      left join public.cueva_routine_publications p on p.id=n.publication_id
      where n.id=new.student_notice_id and (n.publication_id is null or p.student_id=r.student_id)
        and n.title=new.title and n.body=new.body
    ) then return new; end if;
  elsif exists (
    select 1
    from public.cueva_notification_deliveries delivery
    join public.cueva_student_invitations invitation
      on invitation.student_id = new.student_id and invitation.user_id = new.user_id
    join public.cueva_notifications notification on notification.id = delivery.notification_id
    where delivery.id = new.delivery_id and delivery.channel = 'internal'
      and delivery.notification_id = new.notification_id
      and (
        exists(select 1 from public.cueva_periods period
          where period.id=notification.period_id and period.student_id=new.student_id)
        or (notification.first_due_student_id=new.student_id and exists (
          select 1 from cueva_private.student_notice_recipients r
          where r.student_id=new.student_id and r.user_id=new.user_id
        ))
      )
  ) then return new;
  end if;
  raise exception 'Bandeja interna no coincide con la entrega y el alumno' using errcode = '23514';
end;
$$;

create or replace function cueva_private.claim_notification_push_delivery(
  p_delivery_id uuid,
  p_parent_lease_token uuid,
  p_subscription_id uuid,
  p_lease_seconds integer default 120
)
returns table (
  claimed boolean,
  push_delivery_id uuid,
  push_lease_token uuid,
  attempt_number smallint,
  delivery_status text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_local_date date := (v_now at time zone 'America/Argentina/Buenos_Aires')::date;
  v_parent public.cueva_notification_deliveries%rowtype;
  v_notification public.cueva_notifications%rowtype;
  v_period public.cueva_periods%rowtype;
  v_subscription public.cueva_push_subscriptions%rowtype;
  v_child public.cueva_notification_push_deliveries%rowtype;
  v_push_lease uuid;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;
  if p_delivery_id is null or p_parent_lease_token is null or p_subscription_id is null
    or p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 300 then
    raise exception 'Parámetros de reserva push inválidos' using errcode = '22023';
  end if;

  select delivery.* into v_parent
  from public.cueva_notification_deliveries delivery
  where delivery.id = p_delivery_id
    and delivery.channel = 'push'
    and delivery.status = 'processing'
    and delivery.lease_token = p_parent_lease_token
    and delivery.lease_expires_at > v_now
  for key share;
  if not found then
    return query select false, null::uuid, null::uuid, null::smallint, 'stale'::text;
    return;
  end if;

  select notification.* into v_notification
  from public.cueva_notifications notification
  where notification.id = v_parent.notification_id;
  if not found or v_notification.status <> 'pending' or v_notification.due_on <= v_local_date then
    return query select false, null::uuid, null::uuid, null::smallint, 'cancelled'::text;
    return;
  end if;

  select period.* into v_period
  from public.cueva_periods period
  where period.id = v_notification.period_id;
  if not found and v_notification.first_due_student_id is null then
    return query select false, null::uuid, null::uuid, null::smallint, 'cancelled'::text;
    return;
  end if;

  select subscription.* into v_subscription
  from public.cueva_push_subscriptions subscription
  where subscription.id = p_subscription_id
    and subscription.student_id = coalesce(v_notification.first_due_student_id,v_period.student_id)
    and subscription.revoked_at is null
  for update;
  if not found then
    return query select false, null::uuid, null::uuid, null::smallint, 'expired'::text;
    return;
  end if;

  insert into public.cueva_notification_push_deliveries (
    delivery_id, notification_id, subscription_id, next_attempt_at
  ) values (
    p_delivery_id, v_notification.id, p_subscription_id, v_parent.last_attempt_at
  ) on conflict (delivery_id, subscription_id) do nothing;

  select child.* into v_child
  from public.cueva_notification_push_deliveries child
  where child.delivery_id = p_delivery_id and child.subscription_id = p_subscription_id
  for update;

  if v_subscription.expires_at is not null and v_subscription.expires_at <= v_now then
    update public.cueva_push_subscriptions
    set revoked_at = v_now, updated_at = v_now
    where id = p_subscription_id and revoked_at is null;
    update public.cueva_notification_push_deliveries
    set status = 'expired', last_error_code = 'push_subscription_expired',
        lease_token = null, lease_expires_at = null, provider_started_at = null, updated_at = v_now
    where id = v_child.id and status in ('pending','processing');
    return query select false, v_child.id, null::uuid, v_child.attempt_count, 'expired'::text;
    return;
  end if;

  if v_child.status = 'processing' and v_child.lease_expires_at <= v_now then
    insert into public.cueva_notification_push_attempts (
      push_delivery_id, attempt_number, attempted_at, outcome, error_code
    ) values (
      v_child.id, v_child.attempt_count, coalesce(v_child.last_attempt_at, v_now),
      case when v_child.provider_started_at is null then 'failed' else 'unknown' end,
      case when v_child.provider_started_at is null then 'push_lease_expired_before_provider' else 'push_lease_expired_unknown' end
    ) on conflict (push_delivery_id, attempt_number) do nothing;

    update public.cueva_notification_push_deliveries child
    set status = case
          when child.provider_started_at is not null then 'unknown'
          when child.attempt_count >= 5 then 'failed'
          else 'pending'
        end,
        next_attempt_at = case
          when child.provider_started_at is not null or child.attempt_count >= 5 then child.next_attempt_at
          else v_now + make_interval(mins => case child.attempt_count
            when 1 then 15 when 2 then 30 when 3 then 60 else 180 end)
        end,
        last_error_code = case
          when child.provider_started_at is null then 'push_lease_expired_before_provider'
          else 'push_lease_expired_unknown'
        end,
        lease_token = null, lease_expires_at = null, provider_started_at = null, updated_at = v_now
    where child.id = v_child.id
    returning child.* into v_child;

    if v_child.status <> 'pending' then
      return query select false, v_child.id, null::uuid, v_child.attempt_count, v_child.status;
      return;
    end if;
  end if;

  if v_child.status <> 'pending' then
    return query select false, v_child.id, null::uuid, v_child.attempt_count, v_child.status;
    return;
  end if;
  if v_child.next_attempt_at > v_now then
    return query select false, v_child.id, null::uuid, v_child.attempt_count, 'pending'::text;
    return;
  end if;
  if v_child.attempt_count >= 5 then
    update public.cueva_notification_push_deliveries
    set status = 'failed', last_error_code = coalesce(last_error_code, 'push_retries_exhausted'), updated_at = v_now
    where id = v_child.id;
    return query select false, v_child.id, null::uuid, v_child.attempt_count, 'failed'::text;
    return;
  end if;

  v_push_lease := gen_random_uuid();
  update public.cueva_notification_push_deliveries child
  set status = 'processing',
      attempt_count = child.attempt_count + 1,
      last_attempt_at = v_now,
      lease_token = v_push_lease,
      lease_expires_at = v_now + make_interval(secs => p_lease_seconds),
      provider_started_at = null,
      updated_at = v_now
  where child.id = v_child.id
  returning child.* into v_child;

  return query select true, v_child.id, v_push_lease, v_child.attempt_count, 'processing'::text;
end;
$$;

create or replace function cueva_private.mark_notification_push_started(
  p_push_delivery_id uuid,
  p_push_lease_token uuid,
  p_delivery_id uuid,
  p_parent_lease_token uuid
)
returns table (started boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_child public.cueva_notification_push_deliveries%rowtype;
  v_parent public.cueva_notification_deliveries%rowtype;
  v_notification_id uuid;
  v_guard record;
  v_now timestamptz;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;
  if p_push_delivery_id is null or p_push_lease_token is null
    or p_delivery_id is null or p_parent_lease_token is null then
    raise exception 'Identificadores y reservas push son obligatorios' using errcode = '22023';
  end if;

  select child.notification_id into v_notification_id
  from public.cueva_notification_push_deliveries child
  where child.id = p_push_delivery_id and child.delivery_id = p_delivery_id;
  if not found then return query select false; return; end if;

  select * into v_guard
  from cueva_private.guard_notification_period(v_notification_id);
  if not v_guard.eligible then return query select false; return; end if;

  v_now := clock_timestamp();
  select parent.* into v_parent
  from public.cueva_notification_deliveries parent
  where parent.id = p_delivery_id and parent.channel = 'push'
    and parent.status = 'processing' and parent.lease_token = p_parent_lease_token
    and parent.lease_expires_at > v_now
  for key share;
  if not found then return query select false; return; end if;

  select child.* into v_child
  from public.cueva_notification_push_deliveries child
  where child.id = p_push_delivery_id
  for update;
  if not found or v_child.delivery_id <> p_delivery_id or v_child.status <> 'processing'
    or v_child.lease_token is distinct from p_push_lease_token
    or v_child.lease_expires_at <= v_now then
    return query select false; return;
  end if;

  if exists (
      select 1 from public.cueva_notification_preferences preference
      where preference.student_id = (
        select coalesce(notification.first_due_student_id,period.student_id)
        from public.cueva_notifications notification
        left join public.cueva_periods period on period.id=notification.period_id
        where notification.id = v_notification_id
      ) and preference.push_enabled = false
    )
    or not exists (
      select 1 from public.cueva_push_subscriptions subscription
      where subscription.id = v_child.subscription_id and subscription.revoked_at is null
        and (subscription.expires_at is null or subscription.expires_at > v_now)
    ) then
    update public.cueva_notification_push_deliveries
    set status = 'cancelled', last_error_code = 'push_target_no_longer_eligible',
        lease_token = null, lease_expires_at = null, provider_started_at = null, updated_at = v_now
    where id = v_child.id;
    return query select false; return;
  end if;

  update public.cueva_notification_push_deliveries
  set provider_started_at = coalesce(provider_started_at, v_now), updated_at = v_now
  where id = v_child.id;
  return query select true;
end;
$$;

create or replace function cueva_private.finalize_notification_push_delivery(
  p_push_delivery_id uuid, p_push_lease_token uuid, p_outcome text,
  p_provider_reference text default null, p_error_code text default null
)
returns table (finalized boolean, delivery_status text, attempt_number smallint)
language plpgsql security definer set search_path = ''
as $$
declare
  v_child public.cueva_notification_push_deliveries%rowtype;
  v_notification public.cueva_notifications%rowtype;
  v_period public.cueva_periods%rowtype;
  v_now timestamptz;
  v_local_date date;
  v_status text;
  v_error text := p_error_code;
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;
  if p_push_delivery_id is null or p_push_lease_token is null or p_outcome is null
    or p_outcome not in ('sent','failed','unknown','expired')
    or (p_outcome <> 'sent' and (p_error_code is null or length(btrim(p_error_code)) = 0))
    or (p_outcome = 'sent' and p_error_code is not null)
    or (p_provider_reference is not null and length(p_provider_reference) > 200)
    or (p_error_code is not null and length(p_error_code) > 80) then
    raise exception 'Resultado de entrega push inválido' using errcode = '22023';
  end if;
  -- Match the claim path's subscription-before-child lock order.
  select child.* into v_child from public.cueva_notification_push_deliveries child
  where child.id = p_push_delivery_id;
  if not found then raise exception 'Entrega push inexistente' using errcode = 'P0002'; end if;
  perform 1 from public.cueva_push_subscriptions subscription
  where subscription.id = v_child.subscription_id for update;
  select child.* into v_child from public.cueva_notification_push_deliveries child
  where child.id = p_push_delivery_id for update;
  if not found then raise exception 'Entrega push inexistente' using errcode = 'P0002'; end if;
  v_now := clock_timestamp();
  if v_child.status <> 'processing' or v_child.lease_token is distinct from p_push_lease_token
    or v_child.lease_expires_at <= v_now then
    return query select false, v_child.status, v_child.attempt_count; return;
  end if;
  select notification.* into v_notification from public.cueva_notifications notification
  where notification.id = v_child.notification_id;
  select period.* into v_period from public.cueva_periods period
  where period.id = v_notification.period_id;
  v_local_date := (v_now at time zone 'America/Argentina/Buenos_Aires')::date;

  if p_outcome = 'sent' then
    v_status := 'sent';
  elsif p_outcome = 'unknown' then
    v_status := 'unknown';
  elsif p_outcome = 'expired' then
    v_status := 'expired';
  elsif v_notification.status <> 'pending' or v_notification.due_on <= v_local_date
    or not exists (
      select 1 from public.cueva_notification_preferences preference
      where preference.student_id = coalesce(v_notification.first_due_student_id,v_period.student_id) and preference.push_enabled
    ) then
    v_status := 'cancelled';
    v_error := 'push_target_no_longer_eligible';
  elsif v_child.attempt_count >= 5 then
    v_status := 'failed';
  else
    v_status := 'pending';
  end if;

  insert into public.cueva_notification_push_attempts (
    push_delivery_id, attempt_number, attempted_at, outcome, error_code, provider_reference
  ) values (
    v_child.id, v_child.attempt_count, coalesce(v_child.last_attempt_at, v_now),
    p_outcome, p_error_code, p_provider_reference
  );

  update public.cueva_notification_push_deliveries child
  set status = v_status,
      next_attempt_at = case when v_status = 'pending'
        then v_now + make_interval(mins => case v_child.attempt_count
          when 1 then 15 when 2 then 30 when 3 then 60 else 180 end)
        else child.next_attempt_at end,
      provider_reference = p_provider_reference,
      last_error_code = case when v_status = 'sent' then null else v_error end,
      lease_token = null, lease_expires_at = null, provider_started_at = null, updated_at = v_now
  where child.id = v_child.id;

  if p_outcome = 'expired' then
    update public.cueva_push_subscriptions
    set revoked_at = v_now, updated_at = v_now
    where id = v_child.subscription_id and revoked_at is null;
  end if;

  return query select true, v_status, v_child.attempt_count;
end;
$$;

alter table public.cueva_notification_admin_alerts
  add column first_due boolean not null default false;

create or replace function cueva_private.create_notification_admin_alert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_notification public.cueva_notifications%rowtype;
  v_period public.cueva_periods%rowtype;
  v_student public.cueva_students%rowtype;
  v_local_date date;
  v_alert_type text;
begin
  if old.status = 'failed' or new.status <> 'failed' then return new; end if;
  if new.attempt_count <> 5 and coalesce(new.last_error_code,'') not in ('brevo_result_unknown','email_lease_expired_unknown') then return new; end if;
  v_alert_type := case when new.last_error_code in ('brevo_result_unknown','email_lease_expired_unknown') then 'provider_outcome_unknown' else 'retries_exhausted' end;
  select notification.* into v_notification from public.cueva_notifications notification where notification.id = new.notification_id;
  if not found then return new; end if;
  -- Known exhausted retries are relevant only while the parent remains pending
  -- and the due date is future. An uncertain provider outcome always needs
  -- reconciliation, even after the parent is cancelled or the due date passes.
  if v_alert_type = 'retries_exhausted' then
    if v_notification.status <> 'pending' then return new; end if;
    v_local_date := (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date;
    if v_notification.due_on <= v_local_date then return new; end if;
  end if;
  select period.* into v_period from public.cueva_periods period where period.id = v_notification.period_id;
  if not found and v_notification.first_due_student_id is null then return new; end if;
  select student.* into v_student from public.cueva_students student where student.id = coalesce(v_notification.first_due_student_id,v_period.student_id);
  if not found then return new; end if;
  insert into public.cueva_notification_admin_alerts (
    delivery_id,notification_id,student_id,student_name,period_month,reminder_days,channel,attempt_count,failed_at,alert_type,first_due
  ) values (
    new.id,new.notification_id,v_student.id,concat_ws(' ',v_student.first_name,v_student.last_name),
    coalesce(v_period.month,date_trunc('month',v_notification.due_on::timestamp)::date),v_notification.reminder_days,new.channel,new.attempt_count,clock_timestamp(),v_alert_type,v_notification.first_due_student_id is not null
  ) on conflict (delivery_id) do nothing;
  return new;
end;
$$;

create or replace function cueva_private.create_notification_push_unknown_alert()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_parent public.cueva_notification_deliveries%rowtype;
  v_notification public.cueva_notifications%rowtype;
  v_period public.cueva_periods%rowtype;
  v_student public.cueva_students%rowtype;
  v_attempt smallint;
  v_alert_type text;
begin
  if old.status = new.status then return new; end if;
  if new.status = 'unknown' then
    v_alert_type := 'provider_outcome_unknown';
  elsif new.status = 'failed' and new.attempt_count = 5 then
    v_alert_type := 'retries_exhausted';
  else
    return new;
  end if;

  select parent.* into v_parent
  from public.cueva_notification_deliveries parent where parent.id = new.delivery_id;
  if not found then return new; end if;
  select notification.* into v_notification
  from public.cueva_notifications notification where notification.id = new.notification_id;
  if not found then return new; end if;
  select period.* into v_period
  from public.cueva_periods period where period.id = v_notification.period_id;
  if not found and v_notification.first_due_student_id is null then return new; end if;
  select student.* into v_student
  from public.cueva_students student where student.id = coalesce(v_notification.first_due_student_id,v_period.student_id);
  if not found then return new; end if;

  v_attempt := greatest(1, least(5, new.attempt_count));
  insert into public.cueva_notification_admin_alerts as current_alert (
    delivery_id, notification_id, student_id, student_name, period_month,
    reminder_days, channel, attempt_count, failed_at, alert_type, first_due
  ) values (
    v_parent.id, v_notification.id, v_student.id,
    concat_ws(' ', v_student.first_name, v_student.last_name), coalesce(v_period.month,date_trunc('month',v_notification.due_on::timestamp)::date),
    v_notification.reminder_days, 'push', v_attempt, clock_timestamp(),
    v_alert_type,v_notification.first_due_student_id is not null
  ) on conflict (delivery_id) do update
    set alert_type = case
      when current_alert.alert_type = 'provider_outcome_unknown'
        or excluded.alert_type = 'provider_outcome_unknown'
        then 'provider_outcome_unknown'
      else 'retries_exhausted'
    end;
  return new;
end;
$$;

commit;
