begin;

create table cueva_private.routine_template_retirements (
  template_id uuid primary key,
  operation_id uuid not null unique,
  revision integer not null check(revision between 1 and 2147483646),
  actor uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp()
);
alter table cueva_private.routine_template_retirements enable row level security;
revoke all on cueva_private.routine_template_retirements from public,anon,authenticated,service_role;

create function cueva_private.routine_template_retire(p_template uuid,p_revision integer,p_operation uuid)
returns integer language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_revision integer;
  v_prior cueva_private.routine_template_retirements;
begin
  if cueva_private.routine_admin() is not true then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if p_template is null or p_operation is null or p_revision is null or p_revision not between 1 and 2147483646 then
    raise exception 'Identificación de plantilla inválida' using errcode='22023';
  end if;

  perform pg_advisory_xact_lock(903004001);
  select * into v_prior from cueva_private.routine_template_retirements where operation_id=p_operation;
  if found then
    if v_prior.template_id=p_template and v_prior.revision=p_revision and v_prior.actor=v_actor then return p_revision+1; end if;
    raise exception 'La operación identifica otra plantilla o revisión' using errcode='PT409';
  end if;
  select revision into v_revision from public.cueva_routine_templates where id=p_template for update;
  if v_revision is distinct from p_revision then
    raise exception 'La plantilla cambió o fue eliminada' using errcode='PT409';
  end if;

  insert into cueva_private.routine_template_retirements(template_id,operation_id,revision,actor)
    values(p_template,p_operation,p_revision,v_actor);
  delete from public.cueva_routine_text_drafts where kind='template' and owner_id=p_template;
  delete from public.cueva_routine_templates where id=p_template;
  return p_revision+1;
end $$;

create function public.cueva_routine_template_retire(p_template uuid,p_revision integer,p_operation uuid)
returns integer language sql security invoker set search_path='' as $$
  select cueva_private.routine_template_retire($1,$2,$3)
$$;
revoke all on function public.cueva_routine_template_retire(uuid,integer,uuid),
  cueva_private.routine_template_retire(uuid,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.cueva_routine_template_retire(uuid,integer,uuid),
  cueva_private.routine_template_retire(uuid,integer,uuid) to authenticated;

-- The text writer and the compatible public writer both reach this private
-- entry point. Keep their existing validation and write logic in place.
alter function cueva_private.routine_write(text,uuid,integer,text,text,uuid,jsonb)
  rename to routine_write_core;
create function cueva_private.routine_write(
  p_kind text,p_id uuid,p_revision integer,p_content text,p_title text,p_operation uuid,p_plan jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if cueva_private.routine_admin() is not true then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if p_kind='template' then
    perform pg_advisory_xact_lock(903004001);
    if exists(select 1 from cueva_private.routine_template_retirements where template_id=p_id) then
      raise exception 'Esta plantilla fue eliminada. Volvé a Plantillas para empezar otra.' using errcode='PT409';
    end if;
  end if;
  return cueva_private.routine_write_core(p_kind,p_id,p_revision,p_content,p_title,p_operation,p_plan);
end $$;
revoke all on function cueva_private.routine_write(text,uuid,integer,text,text,uuid,jsonb),
  cueva_private.routine_write_core(text,uuid,integer,text,text,uuid,jsonb) from public,anon,authenticated,service_role;

commit;
