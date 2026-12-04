begin;
select plan(6);
select ok((select relrowsecurity from pg_class where oid='cueva_private.routine_retirements'::regclass),
  'routine retirements use row level security');
select ok(not has_table_privilege('authenticated','cueva_private.routine_retirements','select'),
  'sessions cannot read retirement history directly');
select ok(not has_table_privilege('authenticated','cueva_private.routine_retirements','insert'),
  'sessions cannot record retirements directly');
select ok(not has_function_privilege('anon','public.cueva_routine_retire(uuid,integer,uuid,uuid)','execute'),
  'anonymous users cannot retire routines');
select ok(not has_function_privilege('service_role','public.cueva_routine_retire(uuid,integer,uuid,uuid)','execute'),
  'the service API role cannot use the admin retirement operation');
select ok(not has_function_privilege('authenticated','cueva_private.routine_retired_revision(uuid)','execute'),
  'the revision barrier is only visible through its checked readers');
select * from finish();
rollback;
