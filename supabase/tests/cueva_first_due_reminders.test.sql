begin;
select plan(6);
select ok((select relrowsecurity from pg_class where oid='cueva_private.first_due_reminder_rollout'::regclass),
  'the first deadline rollout is private and uses RLS');
select ok(not has_table_privilege('authenticated','cueva_private.first_due_reminder_rollout','update')
  and not has_table_privilege('service_role','cueva_private.first_due_reminder_rollout','update'),
  'application roles cannot activate the rollout');
select is((select enabled from cueva_private.first_due_reminder_rollout where singleton),false,
  'first deadline reminders install disabled');
select ok(not has_function_privilege('anon','public.cueva_prepare_first_due_reminders()','execute')
  and not has_function_privilege('authenticated','public.cueva_prepare_first_due_reminders()','execute'),
  'only the worker can prepare first deadline notifications');
select ok(not has_function_privilege('authenticated','public.cueva_first_due_reminder_context(uuid)','execute'),
  'authenticated clients cannot read arbitrary first deadline notification context');
select ok(has_function_privilege('service_role','public.cueva_prepare_first_due_reminders()','execute')
  and has_function_privilege('service_role','public.cueva_first_due_reminder_context(uuid)','execute'),
  'the financial worker retains preparation and context access');
select * from finish();
rollback;
