begin;
select plan(6);
select ok((select relrowsecurity from pg_class where oid='cueva_private.routine_template_retirements'::regclass),
  'template retirement history uses row level security');
select ok(not has_table_privilege('authenticated','cueva_private.routine_template_retirements','select'),
  'authenticated sessions cannot read template retirement history');
select ok(not has_table_privilege('authenticated','cueva_private.routine_template_retirements','insert'),
  'authenticated sessions cannot directly mark templates retired');
select ok(not has_function_privilege('anon','public.cueva_routine_template_retire(uuid,integer,uuid)','execute'),
  'anonymous sessions cannot call template retirement');
select ok(not has_function_privilege('service_role','public.cueva_routine_template_retire(uuid,integer,uuid)','execute'),
  'a service API role cannot call template retirement');
select ok(not has_function_privilege('authenticated','cueva_private.routine_write_core(text,uuid,integer,text,text,uuid,jsonb)','execute'),
  'authenticated sessions cannot bypass the template write guard');
select * from finish();
rollback;
