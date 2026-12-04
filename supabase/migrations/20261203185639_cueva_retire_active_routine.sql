begin;

create table cueva_private.routine_retirements (
  operation_id uuid primary key,
  student_id uuid not null references public.cueva_students(id) on delete restrict,
  expected_revision integer not null,
  publication_id uuid references public.cueva_routine_publications(id) on delete restrict,
  retired_revision integer not null check(retired_revision > expected_revision),
  actor uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  unique(student_id,retired_revision)
);
alter table cueva_private.routine_retirements enable row level security;
revoke all on cueva_private.routine_retirements from public,anon,authenticated,service_role;

create function cueva_private.routine_retired_revision(p_student uuid) returns integer
language sql stable security invoker set search_path='' as $$
  select coalesce(max(retired_revision),0) from cueva_private.routine_retirements where student_id=p_student
$$;
revoke all on function cueva_private.routine_retired_revision(uuid) from public,anon,authenticated,service_role;

-- All existing student publication, video and workout authorization readers
-- go through this helper. Historical publications remain immutable.
create or replace function cueva_private.routine_latest(student uuid) returns integer
language sql stable security definer set search_path='' as $$
  select max(p.draft_revision) from public.cueva_routine_publications p
    where p.student_id=student and p.draft_revision>cueva_private.routine_retired_revision(student)
      and (cueva_private.routine_admin() or cueva_private.routine_owner(student))
$$;

-- Keep administrative "sin rutina" filters separate from immutable history.
create view public.cueva_active_routine_publications with (security_invoker=true) as
  select p.id,p.student_id from public.cueva_routine_publications p
    where p.draft_revision=cueva_private.routine_latest(p.student_id);
revoke all on public.cueva_active_routine_publications from public,anon,authenticated,service_role;
grant select on public.cueva_active_routine_publications to authenticated;

create function cueva_private.routine_active_states(p_students uuid[])
returns table(student_id uuid, draft_revision integer, retired_revision integer, publication_id uuid)
language plpgsql stable security definer set search_path='' as $$
begin
  if cueva_private.routine_admin() is not true then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if p_students is null or cardinality(p_students)>100 then
    raise exception 'Hasta 100 alumnos por consulta' using errcode='22023';
  end if;
  return query
    select s.id,coalesce(d.revision,0),cueva_private.routine_retired_revision(s.id),p.id
    from public.cueva_students s
    left join public.cueva_routine_drafts d on d.student_id=s.id
    left join public.cueva_routine_publications p on p.student_id=s.id
      and p.draft_revision=cueva_private.routine_latest(s.id)
    where s.id=any(p_students);
end $$;
create function public.cueva_routine_active_states(p_students uuid[])
returns table(student_id uuid, draft_revision integer, retired_revision integer, publication_id uuid)
language sql stable security invoker set search_path='' as $$
  select * from cueva_private.routine_active_states($1)
$$;
revoke all on function public.cueva_routine_active_states(uuid[]),cueva_private.routine_active_states(uuid[])
  from public,anon,authenticated,service_role;
grant execute on function public.cueva_routine_active_states(uuid[]),cueva_private.routine_active_states(uuid[])
  to authenticated;

create function cueva_private.routine_retire(p_student uuid,p_revision integer,p_publication uuid,p_operation uuid)
returns integer language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid := auth.uid();
  v_draft integer;
  v_fence integer;
  v_publication uuid;
  v_latest integer;
  v_prior cueva_private.routine_retirements;
begin
  if cueva_private.routine_admin() is not true then raise exception 'Acceso restringido' using errcode='42501'; end if;
  if p_student is null or p_operation is null or p_revision is null or p_revision<0 then
    raise exception 'Identificación de rutina inválida' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(903004001);
  select * into v_prior from cueva_private.routine_retirements where operation_id=p_operation;
  if found then
    if v_prior.student_id=p_student and v_prior.actor=v_actor and v_prior.expected_revision=p_revision
      and v_prior.publication_id is not distinct from p_publication then return v_prior.retired_revision; end if;
    raise exception 'La operación identifica otra revisión' using errcode='PT409';
  end if;

  v_fence:=cueva_private.routine_retired_revision(p_student);
  select d.revision into v_draft from public.cueva_routine_drafts d where d.student_id=p_student for update;
  select p.id,p.draft_revision into v_publication,v_latest from public.cueva_routine_publications p
    where p.student_id=p_student and p.draft_revision>v_fence order by p.draft_revision desc limit 1;
  if p_revision<>coalesce(v_draft,0) or p_publication is distinct from v_publication
    or (coalesce(v_draft,0)<=v_fence and v_publication is null)
    or greatest(v_draft,v_latest)>=2147483646 then
    raise exception 'La rutina cambió. Recargá el editor antes de eliminarla.' using errcode='PT409';
  end if;
  v_fence:=greatest(coalesce(v_draft,0),coalesce(v_latest,0))+1;
  insert into cueva_private.routine_retirements(operation_id,student_id,expected_revision,publication_id,retired_revision,actor)
    values(p_operation,p_student,p_revision,p_publication,v_fence,v_actor);

  -- Store an empty revision so the existing writer keeps its monotonic CAS,
  -- even for editors that were opened before deletion or before a draft existed.
  insert into public.cueva_routine_drafts(student_id,content,revision,save_id,updated_by,plan)
    values(p_student,'',v_fence,p_operation,v_actor,null)
    on conflict(student_id) do update set content='',plan=null,revision=v_fence,
      save_id=p_operation,updated_by=v_actor,updated_at=clock_timestamp();
  insert into public.cueva_routine_text_drafts(kind,owner_id,revision,format,text_content,block_content,mentions,save_id,updated_by)
    values('draft',p_student,v_fence,'blocks','','','[]',p_operation,v_actor)
    on conflict(kind,owner_id) do update set revision=v_fence,format='blocks',text_content='',
      block_content='',mentions='[]',save_id=p_operation,updated_by=v_actor,updated_at=clock_timestamp();
  return v_fence;
end $$;
create function public.cueva_routine_retire(p_student uuid,p_revision integer,p_publication uuid,p_operation uuid)
returns integer language sql security invoker set search_path='' as $$
  select cueva_private.routine_retire($1,$2,$3,$4)
$$;
revoke all on function public.cueva_routine_retire(uuid,integer,uuid,uuid),cueva_private.routine_retire(uuid,integer,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.cueva_routine_retire(uuid,integer,uuid,uuid),cueva_private.routine_retire(uuid,integer,uuid,uuid)
  to authenticated;


create or replace function cueva_private.routine_text_write(
  p_kind text,
  p_id uuid,
  p_revision integer,
  p_content text,
  p_title text,
  p_operation uuid,
  p_plan jsonb,
  p_format text,
  p_text_content text,
  p_mentions jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_previous jsonb := '[]'::jsonb;
  v_mention jsonb;
  v_start integer;
  v_end integer;
  v_previous_end integer := 0;
  v_previous_index integer;
  v_length integer;
  v_previous_text text := '';
  v_prefix_chars integer := 0;
  v_suffix_chars integer := 0;
  v_old_chars integer := 0;
  v_new_chars integer := 0;
  v_old_suffix_start integer := 0;
  v_new_suffix_start integer := 0;
  v_scan integer := 0;
  v_candidate jsonb;
  v_revision integer;
  v_base_content text;
  v_publication public.cueva_routine_publications;
  v_existing public.cueva_routine_text_publications;
begin
  if not cueva_private.routine_admin() then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('draft','template','publish')
    or p_id is null or p_operation is null
    or p_revision is null or p_revision < 0
    or p_format is null or p_format not in ('blocks','text')
    or p_text_content is null or length(p_text_content) > 40000
    or jsonb_typeof(p_mentions) is distinct from 'array'
  then
    raise exception 'Documento de texto libre inválido' using errcode = '22023';
  end if;
  if jsonb_array_length(p_mentions) > 300 then
    raise exception 'Demasiadas menciones' using errcode = '22023';
  end if;

  if p_kind = 'publish' and p_format = 'text' and length(btrim(p_text_content)) = 0 then
    raise exception 'Escribí una rutina en texto libre antes de publicar' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(903004001);
  if p_kind <> 'template' and p_revision < cueva_private.routine_retired_revision(p_id) then
    raise exception 'Esta rutina fue eliminada. Recargá para empezar una nueva.' using errcode='PT409';
  end if;

  -- Publication retries are compared to their immutable committed snapshot,
  -- not to a draft that may since have advanced.
  if p_kind = 'publish' then
    v_base_content := case when p_format = 'text' then p_text_content else p_content end;
    select * into v_publication
    from public.cueva_routine_publications
    where id = p_operation;
    select * into v_existing
    from public.cueva_routine_text_publications
    where publication_id = p_operation;
    if found then
      if v_publication.id is null
        or v_publication.student_id <> p_id
        or v_publication.draft_revision <> p_revision
        or v_publication.content <> v_base_content
        or v_publication.plan is distinct from p_plan
        or v_publication.published_by <> auth.uid()
        or v_existing.student_id <> p_id
        or v_existing.format <> p_format
        or v_existing.text_content <> p_text_content
        or v_existing.block_content <> p_content
        or v_existing.mentions <> p_mentions
        or v_existing.published_by <> auth.uid()
      then
        raise exception 'La publicación ya contiene otra versión' using errcode = '22023';
      end if;
      return to_jsonb(v_publication) || jsonb_build_object(
        'format', v_existing.format,
        'text_content', v_existing.text_content,
        'block_content', v_existing.block_content,
        'mentions', v_existing.mentions
      );
    end if;
  end if;

  if p_kind in ('draft','template') then
    select mentions, text_content into v_previous, v_previous_text
    from public.cueva_routine_text_drafts
    where kind = p_kind and owner_id = p_id;
  else
    select mentions, text_content into v_previous, v_previous_text
    from public.cueva_routine_text_drafts
    where kind = 'draft' and owner_id = p_id;
  end if;
  v_previous := coalesce(v_previous, '[]'::jsonb);
  v_previous_text := coalesce(v_previous_text, '');

  -- Find the unchanged prefix and suffix in code points.
  -- A historical inactive mention may only stay
  -- wholly inside one of those unchanged regions.
  v_old_chars := char_length(v_previous_text);
  v_new_chars := char_length(p_text_content);
  while v_prefix_chars < least(v_old_chars, v_new_chars) loop
    exit when substr(v_previous_text, v_prefix_chars + 1, 1)
      <> substr(p_text_content, v_prefix_chars + 1, 1);
    v_prefix_chars := v_prefix_chars + 1;
  end loop;
  while v_suffix_chars < least(v_old_chars - v_prefix_chars, v_new_chars - v_prefix_chars) loop
    exit when substr(v_previous_text, v_old_chars - v_suffix_chars, 1)
      <> substr(p_text_content, v_new_chars - v_suffix_chars, 1);
    v_suffix_chars := v_suffix_chars + 1;
  end loop;
  v_old_suffix_start := v_old_chars - v_suffix_chars;
  v_new_suffix_start := v_new_chars - v_suffix_chars;

  v_length := char_length(p_text_content);
  for v_mention in select value from jsonb_array_elements(p_mentions) loop
    if jsonb_typeof(v_mention) is distinct from 'object'
      or (v_mention - 'exercise_id' - 'start' - 'end' - 'text') <> '{}'::jsonb
      or coalesce(v_mention->>'exercise_id','') !~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
      or jsonb_typeof(v_mention->'start') is distinct from 'number'
      or jsonb_typeof(v_mention->'end') is distinct from 'number'
      or coalesce(v_mention->>'start','') !~ '^(0|[1-9][0-9]*)$'
      or coalesce(v_mention->>'end','') !~ '^(0|[1-9][0-9]*)$'
      or jsonb_typeof(v_mention->'text') is distinct from 'string'
      or coalesce(v_mention->>'text','') = ''
    then
      raise exception 'Referencia de ejercicio inválida' using errcode = '22023';
    end if;

    v_start := (v_mention->>'start')::integer;
    v_end := (v_mention->>'end')::integer;
    if v_start < v_previous_end or v_start < 0 or v_end <= v_start or v_end > v_length
      or substr(p_text_content, v_start + 1, v_end - v_start) is distinct from v_mention->>'text'
    then
      raise exception 'Los rangos de menciones no coinciden con el texto' using errcode = '22023';
    end if;
    v_previous_end := v_end;

    if not exists (
      select 1 from public.cueva_exercises e
      where e.id = (v_mention->>'exercise_id')::uuid and e.active
    ) then
      -- An inactive reference may survive an edit only once for each
      -- matching historical occurrence. Consume that occurrence so copying
      -- the same exercise ID cannot authorize additional new mentions.
      v_previous_index := null;
      for v_candidate in
        select old_mention.value
        from jsonb_array_elements(v_previous) with ordinality old_mention(value, ordinality)
        where old_mention.value->>'exercise_id' = v_mention->>'exercise_id'
          and old_mention.value->>'text' = v_mention->>'text'
        order by old_mention.ordinality
      loop
        v_scan := (v_candidate->>'start')::integer;
        if (v_candidate->>'end')::integer <= v_prefix_chars
           and v_start = v_scan
           and v_end = (v_candidate->>'end')::integer then
          v_previous_index := null;
          select (old_mention.ordinality - 1)::integer into v_previous_index
          from jsonb_array_elements(v_previous) with ordinality old_mention(value, ordinality)
          where old_mention.value = v_candidate
          limit 1;
          exit;
        elsif v_scan >= v_old_suffix_start
          and v_start = v_new_suffix_start + (v_scan - v_old_suffix_start)
          and v_end = v_new_suffix_start + ((v_candidate->>'end')::integer - v_old_suffix_start) then
          select (old_mention.ordinality - 1)::integer into v_previous_index
          from jsonb_array_elements(v_previous) with ordinality old_mention(value, ordinality)
          where old_mention.value = v_candidate
          limit 1;
          exit;
        end if;
      end loop;

      if v_previous_index is null then
        raise exception 'El ejercicio no existe o está inactivo para una nueva mención'
          using errcode = '22023';
      end if;
      v_previous := v_previous - v_previous_index;
    end if;
  end loop;

  v_base_content := case when p_format = 'text' then p_text_content else p_content end;
  v_result := cueva_private.routine_write(
    p_kind, p_id, p_revision, v_base_content, p_title, p_operation, p_plan
  );
  v_revision := (v_result->>'revision')::integer;

  if p_kind = 'publish' then
    select * into v_publication
    from public.cueva_routine_publications
    where id = p_operation;
    if not found then
      raise exception 'No se encontró la publicación confirmada' using errcode = '40001';
    end if;

    if v_publication.student_id <> p_id
      or v_publication.draft_revision <> p_revision
      or v_publication.content <> v_base_content
      or v_publication.published_by <> auth.uid()
    then
      raise exception 'La publicación no coincide con el borrador confirmado' using errcode = '40001';
    end if;

    if not exists (
      select 1 from public.cueva_routine_text_drafts d
      where d.kind = 'draft' and d.owner_id = p_id
    ) and (p_format <> 'blocks' or p_text_content <> '' or p_mentions <> '[]'::jsonb) then
      raise exception 'Guardá el documento de texto antes de publicar' using errcode = '40001';
    end if;

    if exists (
      select 1 from public.cueva_routine_text_drafts d
      where d.kind = 'draft' and d.owner_id = p_id
        and (d.revision <> p_revision or d.format <> p_format
          or d.text_content <> p_text_content or d.block_content <> p_content
          or d.mentions <> p_mentions)
    ) then
      raise exception 'Guardá el documento de texto antes de publicar' using errcode = '40001';
    end if;

    insert into public.cueva_routine_text_publications (
      publication_id, student_id, format, text_content, block_content, mentions, published_by
    ) values (
      p_operation, p_id, p_format, p_text_content, p_content, p_mentions, auth.uid()
    ) on conflict (publication_id) do nothing;

    select * into v_existing
    from public.cueva_routine_text_publications
    where publication_id = p_operation;
    if v_existing.student_id <> p_id or v_existing.format <> p_format
      or v_existing.text_content <> p_text_content or v_existing.block_content <> p_content
      or v_existing.mentions <> p_mentions or v_existing.published_by <> auth.uid()
    then
      raise exception 'La publicación ya contiene otro documento de texto' using errcode = '22023';
    end if;

    return to_jsonb(v_publication) || jsonb_build_object(
      'format', v_existing.format,
      'text_content', v_existing.text_content,
      'block_content', v_existing.block_content,
      'mentions', v_existing.mentions
    );
  end if;

  insert into public.cueva_routine_text_drafts (
    kind, owner_id, revision, format, text_content, block_content, mentions, save_id, updated_by, updated_at
  ) values (
    p_kind, p_id, v_revision, p_format, p_text_content, p_content, p_mentions, p_operation, auth.uid(), clock_timestamp()
  )
  on conflict (kind, owner_id) do update set
    revision = excluded.revision,
    format = excluded.format,
    text_content = excluded.text_content,
    block_content = excluded.block_content,
    mentions = excluded.mentions,
    save_id = excluded.save_id,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at
  where public.cueva_routine_text_drafts.revision + 1 = excluded.revision;

  if not exists (
    select 1 from public.cueva_routine_text_drafts d
    where d.kind = p_kind and d.owner_id = p_id
      and d.revision = v_revision and d.save_id = p_operation
      and d.format = p_format and d.text_content = p_text_content
      and d.block_content = p_content and d.mentions = p_mentions
  ) then
    raise exception 'El documento de texto cambió en otra ventana' using errcode = '40001';
  end if;

  return v_result || jsonb_build_object(
    'format', p_format,
    'text_content', p_text_content,
    'block_content', p_content,
    'mentions', p_mentions
  );
end;
$$;

commit;
