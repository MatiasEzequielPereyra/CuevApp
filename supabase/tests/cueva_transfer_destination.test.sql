begin;
select plan(16);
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

insert into auth.users(id,aud,role,email,created_at,updated_at) values
  ('fe100000-0000-4000-8000-000000000001','authenticated','authenticated','destination-admin@example.test',now(),now()),
  ('fe100000-0000-4000-8000-000000000002','authenticated','authenticated','destination-member@example.test',now(),now());
insert into auth.sessions(id,user_id,created_at,updated_at) values
  ('fe200000-0000-4000-8000-000000000001','fe100000-0000-4000-8000-000000000001',now(),now()),
  ('fe200000-0000-4000-8000-000000000002','fe100000-0000-4000-8000-000000000002',now(),now());
insert into cueva_private.access_state(user_id,ready,session_not_before) values
  ('fe100000-0000-4000-8000-000000000001',true,now()-interval '1 minute'),
  ('fe100000-0000-4000-8000-000000000002',true,now()-interval '1 minute');
insert into public.cueva_profiles(user_id,role) values
  ('fe100000-0000-4000-8000-000000000001','admin'),('fe100000-0000-4000-8000-000000000002','alumno');
select set_config('request.jwt.claim.sub','fe100000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"fe100000-0000-4000-8000-000000000001","role":"authenticated","session_id":"fe200000-0000-4000-8000-000000000001"}',true);
set local role authenticated;
select is(public.cueva_save_transfer_destination(0,'Titular de prueba','CUEVA.PRUEBA',repeat('0',22),'',true)->>'account',
  repeat('0',22),'original writer payload still saves a 22 digit account');
select throws_ok($q$select public.cueva_save_transfer_destination(1,'Titular de prueba','cueva.prueba','123','',true)$q$,
  '23514',null,'non-null account must contain 22 digits');
select is(public.cueva_save_transfer_destination(1,'Titular de prueba','cueva.prueba','  ','',true)->'account',
  'null'::jsonb,'removing an account saves null');
select is(public.cueva_transfer_destination(true)->>'alias','cueva.prueba','enabled destination keeps the required alias');
select throws_ok($q$select public.cueva_save_transfer_destination(1,'Titular de prueba','cueva.prueba',null,'',true)$q$,
  'PT409',null,'old version cannot overwrite the new one');
select is(public.cueva_save_transfer_destination(2,'Titular de prueba','cueva.prueba',repeat('1',22),'',true)->>'account',
  repeat('1',22),'an account can be added after being removed');
select is(public.cueva_save_transfer_destination(3,'Titular de prueba','cueva.prueba',null,'',true)->'account',
  'null'::jsonb,'explicit SQL null keeps the account optional');
reset role;
select results_eq('select version, account from cueva_private.transfer_destination_versions order by version',
  $$values (1,repeat('0',22)),(2,null::text),(3,repeat('1',22)),(4,null::text)$$,
  'all versions retain their original account values');
select set_config('request.jwt.claim.sub','fe100000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"fe100000-0000-4000-8000-000000000002","role":"authenticated","session_id":"fe200000-0000-4000-8000-000000000002"}',true);
set local role authenticated;
select throws_ok($q$select public.cueva_save_transfer_destination(4,'Titular de prueba','cueva.prueba',null,'',true)$q$,
  '42501',null,'student still cannot update the destination');
reset role;
select * from finish();
rollback;
