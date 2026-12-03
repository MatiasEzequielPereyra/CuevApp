begin;
select plan(8);
select ok((select relrowsecurity from pg_class where oid='cueva_private.membership_first_due_versions'::regclass),
  'first due revisions have RLS');
select ok(not has_table_privilege('authenticated','cueva_private.membership_first_due_versions','select'),
  'sessions cannot read audit rows directly');
select ok(not has_table_privilege('authenticated','cueva_private.membership_first_due_versions','insert'),
  'sessions cannot append audit rows directly');
select ok(not has_function_privilege('anon','public.cueva_membership_set_first_due(uuid,uuid,integer,date,text)','execute'),
  'anonymous users cannot set the first deadline');
select ok(not has_function_privilege('service_role','public.cueva_membership_set_first_due(uuid,uuid,integer,date,text)','execute'),
  'service role cannot call the authenticated deadline writer');
select ok(not has_function_privilege('anon','public.cueva_membership_upcoming_dues()','execute'),
  'upcoming list excludes anonymous users');
select ok(not has_function_privilege('service_role','public.cueva_membership_upcoming_dues()','execute'),
  'upcoming list excludes API service role');
select ok(not has_function_privilege('authenticated','cueva_private.membership_due_candidates()','execute'),
  'authenticated API users cannot bypass the admin check to read candidate rows');
select * from finish();
rollback;
