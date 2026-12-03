begin;

-- A CHECK still rejects non-null values that aren't 22 digits.
alter table cueva_private.transfer_destination_versions alter column account drop not null;

create or replace function cueva_private.save_transfer_destination(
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
  values(p_expected+1,btrim(p_holder),lower(btrim(p_alias)),nullif(btrim(p_account),''),
    nullif(btrim(p_institution),''),p_enabled,auth.uid()) returning * into saved;
  return to_jsonb(saved)-'actor'-'recorded_at';
end $$;

commit;
