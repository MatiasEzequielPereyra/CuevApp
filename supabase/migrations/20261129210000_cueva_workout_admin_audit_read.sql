begin;

-- Audit records are readable only through an admin-checked, student/exercise-scoped RPC.
create function cueva_private.workout_admin_audit_history(
  p_student_id uuid, p_exercise_id uuid, p_limit integer default 20
) returns jsonb
language plpgsql security definer set search_path = ''
as $audit_history$
declare v_result jsonb;
begin
  if not cueva_private.routine_admin() then
    raise exception 'Acceso restringido' using errcode = '42501';
  end if;
  if p_student_id is null or p_exercise_id is null
    or p_limit is null or p_limit not between 1 and 50
    or not exists (select 1 from public.cueva_students s where s.id=p_student_id)
  then
    raise exception 'Consulta de auditoría inválida' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',a.id,'entry_id',a.entry_id,'action',a.action,'before_state',a.before_state,
    'after_state',a.after_state,'created_at',a.created_at,
    'actor_user_id',a.actor_user_id,'actor_email',u.email
  ) order by a.created_at desc,a.id desc),'[]'::jsonb)
  into v_result
  from (
    select audit.*
    from public.cueva_workout_admin_audit audit
    join public.cueva_workout_entries entry on entry.id=audit.entry_id
    where audit.student_id=p_student_id and entry.exercise_id=p_exercise_id
    order by audit.created_at desc,audit.id desc
    limit p_limit
  ) a
  join auth.users u on u.id=a.actor_user_id;

  return v_result;
end;
$audit_history$;
revoke all on function cueva_private.workout_admin_audit_history(uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function cueva_private.workout_admin_audit_history(uuid,uuid,integer) to authenticated;

create function public.cueva_workout_admin_audit_history(
  p_student_id uuid,p_exercise_id uuid,p_limit integer default 20
) returns jsonb language sql security invoker set search_path=''
as $audit_history_public$
  select cueva_private.workout_admin_audit_history(p_student_id,p_exercise_id,p_limit)
$audit_history_public$;
revoke all on function public.cueva_workout_admin_audit_history(uuid,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.cueva_workout_admin_audit_history(uuid,uuid,integer) to authenticated;

commit;
