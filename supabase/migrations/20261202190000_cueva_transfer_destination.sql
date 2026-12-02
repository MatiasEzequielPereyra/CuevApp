begin;

create table cueva_private.transfer_destination_versions (
  version integer primary key check (version > 0),
  holder text not null check (char_length(holder) between 2 and 120 and holder !~ '[[:cntrl:]]'),
  alias text not null check (alias ~ '^[A-Za-z0-9.-]{6,20}$'),
  account text not null check (account ~ '^[0-9]{22}$'),
  institution text check (char_length(institution) between 1 and 100 and institution !~ '[[:cntrl:]]'),
  enabled boolean not null,
  actor uuid not null,
  recorded_at timestamptz not null default clock_timestamp()
);
alter table cueva_private.transfer_destination_versions enable row level security;
revoke all on cueva_private.transfer_destination_versions from public,anon,authenticated,service_role;

create function cueva_private.transfer_destination(p_admin boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare destination cueva_private.transfer_destination_versions;
begin
  if p_admin is true then
    if cueva_private.billing_admin() is not true then raise exception 'Acceso restringido' using errcode='42501'; end if;
  elsif not exists(select 1 from public.cueva_students s where s.id=cueva_private.receipt_student() and s.active) then
    raise exception 'Acceso restringido' using errcode='42501';
  end if;
  select * into destination from cueva_private.transfer_destination_versions order by version desc limit 1;
  if not found then return null; end if;
  if p_admin is not true and not destination.enabled then return null; end if;
  return to_jsonb(destination)-'actor'-'recorded_at';
end $$;

create function cueva_private.save_transfer_destination(
  p_expected integer,p_holder text,p_alias text,p_account text,p_institution text,p_enabled boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  prior cueva_private.transfer_destination_versions;
  saved cueva_private.transfer_destination_versions;
begin
  if cueva_private.billing_admin() is not true then raise exception 'Acceso restringido' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(903004002);
  select * into prior from cueva_private.transfer_destination_versions order by version desc limit 1;
  if p_expected is distinct from coalesce(prior.version,0) then
    raise exception 'Los datos de transferencia cambiaron' using errcode='PT409';
  end if;
  insert into cueva_private.transfer_destination_versions(version,holder,alias,account,institution,enabled,actor)
  values(p_expected+1,btrim(p_holder),lower(btrim(p_alias)),btrim(p_account),
    nullif(btrim(p_institution),''),p_enabled,auth.uid()) returning * into saved;
  return to_jsonb(saved)-'actor'-'recorded_at';
end $$;

create function public.cueva_transfer_destination(p_admin boolean)
returns jsonb language sql stable security invoker set search_path='' as $$
  select cueva_private.transfer_destination($1)
$$;
create function public.cueva_save_transfer_destination(
  p_expected integer,p_holder text,p_alias text,p_account text,p_institution text,p_enabled boolean
) returns jsonb language sql security invoker set search_path='' as $$
  select cueva_private.save_transfer_destination($1,$2,$3,$4,$5,$6)
$$;
revoke all on function cueva_private.transfer_destination(boolean),public.cueva_transfer_destination(boolean),
  cueva_private.save_transfer_destination(integer,text,text,text,text,boolean),
  public.cueva_save_transfer_destination(integer,text,text,text,text,boolean)
  from public,anon,authenticated,service_role;
grant execute on function cueva_private.transfer_destination(boolean),public.cueva_transfer_destination(boolean),
  cueva_private.save_transfer_destination(integer,text,text,text,text,boolean),
  public.cueva_save_transfer_destination(integer,text,text,text,text,boolean)
  to authenticated;

create function cueva_private.receipt_review_amounts(p_receipts uuid[])
returns table (id uuid, balance text) language plpgsql stable security definer set search_path='' as $$
begin
  if cueva_private.billing_admin() is not true then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if coalesce(cardinality(p_receipts),0)>50 then raise exception 'Demasiados comprobantes' using errcode='22023'; end if;
  return query select r.id,cueva_private.receipt_balance(r.period_id)::text
    from public.cueva_payment_receipts r where r.id=any(p_receipts) and r.state='pending';
end $$;
create function public.cueva_receipt_review_amounts(p_receipts uuid[])
returns table (id uuid, balance text) language sql stable security invoker set search_path='' as $$
  select * from cueva_private.receipt_review_amounts($1)
$$;
revoke all on function cueva_private.receipt_review_amounts(uuid[]),public.cueva_receipt_review_amounts(uuid[])
  from public,anon,authenticated,service_role;
grant execute on function cueva_private.receipt_review_amounts(uuid[]),public.cueva_receipt_review_amounts(uuid[]) to authenticated;
commit;
