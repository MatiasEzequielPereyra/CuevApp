begin;
select plan(7);
select ok(not has_function_privilege('anon','public.cueva_transfer_destination(boolean)','execute'),
  'guests cannot query transfer destinations');
select ok(not has_function_privilege('anon','public.cueva_save_transfer_destination(integer,text,text,text,text,boolean)','execute'),
  'guests cannot write transfer destinations');
select ok(not has_table_privilege('authenticated','cueva_private.transfer_destination_versions','select'),
  'sessions cannot read audit versions directly');
select ok(not has_table_privilege('authenticated','cueva_private.transfer_destination_versions','insert'),
  'sessions cannot append to the audit directly');
select ok(not has_table_privilege('service_role','cueva_private.transfer_destination_versions','update'),
  'API service role cannot change an audited version');
select ok((select relrowsecurity from pg_class where oid='cueva_private.transfer_destination_versions'::regclass),
  'private destination table has RLS');
select is((select count(*)::integer from cueva_private.transfer_destination_versions),0,
  'installation contains no destination data');
select * from finish();
rollback;
