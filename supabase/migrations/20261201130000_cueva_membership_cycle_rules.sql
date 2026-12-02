begin;

-- CUEVA-FIN-001A: private, side-effect-free calendar rules.
-- No existing writer, period, receipt, reminder or permission is modified.
-- Dates are local business dates; callers must obtain them from confirmed
-- payments and the America/Argentina/Buenos_Aires business calendar.
create function cueva_private.membership_cycle_dates(
  p_paid_on date, p_previous_expires_on date, p_previous_anchor smallint
) returns table (starts_on date, expires_on date, anchor_day smallint)
language plpgsql immutable security invoker set search_path = '' as $$
declare
  start_date date;
  anchor smallint;
begin
  if p_paid_on is null or not isfinite(p_paid_on)
    or p_paid_on not between date '1900-01-01' and date '2100-11-30'
    or (p_previous_expires_on is null) <> (p_previous_anchor is null)
    or (p_previous_expires_on is not null and
      (not isfinite(p_previous_expires_on)
       or p_previous_expires_on not between date '1900-01-01' and date '2100-11-30'
       or p_previous_anchor not between 1 and 31))
  then
    raise exception 'Referencia de membresía inválida' using errcode = '22023';
  end if;
  if p_previous_expires_on is not null then
    if p_previous_expires_on <> cueva_private.monthly_due_date(
      p_previous_anchor, date_trunc('month', p_previous_expires_on::timestamp)::date)
    then
      raise exception 'Referencia de vencimiento inconsistente' using errcode = '22023';
    end if;
  end if;
  if p_previous_expires_on is not null and p_paid_on <= p_previous_expires_on then
    start_date := p_previous_expires_on;
    anchor := p_previous_anchor;
  else
    start_date := p_paid_on;
    anchor := extract(day from p_paid_on)::smallint;
  end if;
  return query select start_date,
    cueva_private.monthly_due_date(anchor, (date_trunc('month', start_date::timestamp) + interval '1 month')::date),
    anchor;
end;
$$;

-- A calendar schedule, not a delivery engine. Only dates exactly matching
-- the three events are returned. Delivery idempotency and current ledger
-- validation must still run under the existing transaction lock.
create function cueva_private.membership_reminder_kind(
  p_today date, p_expires_on date, p_active boolean, p_renewal_balance bigint,
  p_receipt_pending boolean
) returns text
language plpgsql immutable security invoker set search_path = '' as $$
begin
  if p_today is null or p_expires_on is null or not isfinite(p_today)
    or not isfinite(p_expires_on)
    or p_today not between date '1900-01-01' and date '2101-01-01'
    or p_expires_on not between date '1900-01-01' and date '2100-12-31'
    or p_active is null or p_renewal_balance is null
    or p_renewal_balance < 0 or p_receipt_pending is null
  then
    raise exception 'Estado de recordatorio inválido' using errcode = '22023';
  end if;
  if not p_active or p_receipt_pending or p_renewal_balance = 0 then
    return null;
  end if;
  return case p_today - p_expires_on
    when -3 then 'three_days_before'
    when 0 then 'due_today'
    when 1 then 'one_day_overdue'
    else null
  end;
end;
$$;

revoke all on function cueva_private.membership_cycle_dates(date,date,smallint),
  cueva_private.membership_reminder_kind(date,date,boolean,bigint,boolean)
from public, anon, authenticated, service_role;

commit;
