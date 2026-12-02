begin;
select plan(111);
select ok(not has_function_privilege('anon','cueva_private.membership_prepare_cycle(uuid,uuid)','EXECUTE'),'anon cannot call private preparation');
select ok(not has_table_privilege('anon','cueva_private.membership_cycles','INSERT'),'anon cannot insert cycle');
select ok(not has_table_privilege('anon','cueva_private.membership_cycle_events','UPDATE'),'anon cannot rewrite events');
select ok(not has_function_privilege('authenticated','cueva_private.membership_prepare_cycle(uuid,uuid)','EXECUTE'),'authenticated cannot call private preparation');
select ok(not has_table_privilege('authenticated','cueva_private.membership_cycles','INSERT'),'authenticated cannot insert cycle');
select ok(not has_table_privilege('authenticated','cueva_private.membership_cycle_events','UPDATE'),'authenticated cannot rewrite events');
select ok(not has_function_privilege('service_role','cueva_private.membership_prepare_cycle(uuid,uuid)','EXECUTE'),'service_role cannot call private preparation');
select ok(not has_table_privilege('service_role','cueva_private.membership_cycles','INSERT'),'service_role cannot insert cycle');
select ok(not has_table_privilege('service_role','cueva_private.membership_cycle_events','UPDATE'),'service_role cannot rewrite events');
insert into auth.users(id,aud,role,email,created_at,updated_at) values
('f7200000-0000-4000-8000-000000000001','authenticated','authenticated','cycle-admin@example.test',now(),now()),
('f7200000-0000-4000-8000-000000000002','authenticated','authenticated','cycle-member@example.test',now(),now());
insert into auth.sessions(id,user_id,created_at,updated_at) values
('f7300000-0000-4000-8000-000000000001','f7200000-0000-4000-8000-000000000001',now(),now()),('f7300000-0000-4000-8000-000000000002','f7200000-0000-4000-8000-000000000002',now(),now());
insert into cueva_private.access_state(user_id,ready,session_not_before) values
('f7200000-0000-4000-8000-000000000001',true,now()-interval '1 minute'),('f7200000-0000-4000-8000-000000000002',true,now()-interval '1 minute');
insert into public.cueva_profiles(user_id,role) values ('f7200000-0000-4000-8000-000000000001','admin'),('f7200000-0000-4000-8000-000000000002','alumno');
insert into public.cueva_students(id,first_name,last_name,email,joined_on,active) values
('f7100000-0000-4000-8000-000000000001','Test','Cycle','cycle-first@example.test',(now() at time zone 'America/Argentina/Buenos_Aires')::date,true),
('f7100000-0000-4000-8000-000000000002','Test','Legacy','cycle-legacy@example.test',(now() at time zone 'America/Argentina/Buenos_Aires')::date,true),
('f7100000-0000-4000-8000-000000000003','Test','Inactive','cycle-inactive@example.test',(now() at time zone 'America/Argentina/Buenos_Aires')::date,false),
('f7100000-0000-4000-8000-000000000004','Test','Member','cycle-member@example.test',(now() at time zone 'America/Argentina/Buenos_Aires')::date,true);
insert into public.cueva_student_invitations(student_id,email,user_id,state,lease,requested_by)
values('f7100000-0000-4000-8000-000000000004','cycle-member@example.test','f7200000-0000-4000-8000-000000000002','sent','f7500000-0000-4000-8000-000000000001','f7200000-0000-4000-8000-000000000001');
create temp table cycle_test_ids(name text primary key,period_id uuid);
grant select on cycle_test_ids to authenticated;

select set_config('request.jwt.claim.sub','f7200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','f7200000-0000-4000-8000-000000000001','role','authenticated','session_id','f7300000-0000-4000-8000-000000000001')::text,true);
-- Migration CI seeds a real historical price for its legacy receipt fixture.
-- Temporarily move applicable price versions beyond the test clock only in
-- this rolled-back test transaction. Preserve IDs, foreign keys and cents.
create temp table cycle_test_saved_prices as
select id,effective_month from public.cueva_prices
where effective_month <= date_trunc('month',now() at time zone 'America/Argentina/Buenos_Aires')::date;
update public.cueva_prices p set effective_month = (saved.effective_month + interval '10000 years')::date
from cycle_test_saved_prices saved where p.id = saved.id;
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,null)$q$,'P0001',null,'missing price creates no quota');
select is((select count(*)::integer from public.cueva_periods where student_id='f7100000-0000-4000-8000-000000000001'),0,'no quota after missing price');
-- Restore fixture price versions before testing real ledger operations.
update public.cueva_prices p set effective_month = saved.effective_month
from cycle_test_saved_prices saved where p.id = saved.id;
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000001',jsonb_build_object('kind','price','month',to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM'),'cents','10000')),'f7400000-0000-4000-8000-000000000001'::uuid,'admin configures price');
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,null)$q$,'42501',null,'private function not exposed even to admin');
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000002',jsonb_build_object('kind','period','student_id','f7100000-0000-4000-8000-000000000002','month',to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM'))),'f7400000-0000-4000-8000-000000000002'::uuid,'legacy period remains available');
reset role;
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000002'::uuid,null)$q$,'P0001',null,'legacy period is never silently duplicated');
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000003'::uuid,null)$q$,'42501',null,'inactive student cannot open cycle');
select set_config('request.jwt.claim.sub','f7200000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','f7200000-0000-4000-8000-000000000002','role','authenticated','session_id','f7300000-0000-4000-8000-000000000002')::text,true);
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,null)$q$,'42501',null,'ownership enforced inside future wrapper target');
set local role authenticated;
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000004'::uuid,null)$q$,'42501',null,'student cannot invoke private prepare directly');
select throws_ok($q$select public.cueva_billing_write('f7400000-0000-4000-8000-000000000003',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000002','period_id','f7400000-0000-4000-8000-000000000002','cents','100','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date,'method','efectivo'))$q$,'42501',null,'student cannot confirm payment');
reset role;
insert into cycle_test_ids values('own',cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000004'::uuid,null));
select is((select count(*)::integer from public.cueva_periods where student_id='f7100000-0000-4000-8000-000000000004'),1,'trusted internal path binds own student only');
select set_config('request.jwt.claim.sub','f7200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','f7200000-0000-4000-8000-000000000001','role','authenticated','session_id','f7300000-0000-4000-8000-000000000001')::text,true);
insert into cycle_test_ids values('first',cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,null));
select is(cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,null),(select period_id from cycle_test_ids where name='first'),'first quota replay is idempotent');
select is((select cents from public.cueva_periods where id=(select period_id from cycle_test_ids where name='first')),10000::bigint,'price snapshot in cents');
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,(select period_id from cycle_test_ids where name='first'))$q$,'P0001',null,'cannot renew unpaid first quota');
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000010',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),'cents','4000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date-2,'method','efectivo')),'f7400000-0000-4000-8000-000000000010'::uuid,'partial payment accepted');
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000010',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),'cents','4000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date-2,'method','efectivo')),'f7400000-0000-4000-8000-000000000010'::uuid,'partial replay no duplicate');
select throws_ok($q$select public.cueva_billing_write('f7400000-0000-4000-8000-000000000011',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),'cents','6001','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date,'method','efectivo'))$q$,'P0001',null,'excess rejected');
select throws_ok($q$select public.cueva_billing_write('f7400000-0000-4000-8000-000000000012',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),'cents','6000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date+1,'method','efectivo'))$q$,'22023',null,'future payment rejected');
reset role;
select is((select kind from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first') order by event_no desc limit 1),null::text,'partial does not grant membership');
select is(cueva_private.receipt_balance((select period_id from cycle_test_ids where name='first')),6000::numeric,'partial balance unchanged after failures');
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000013',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),'cents','6000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date,'method','efectivo')),'f7400000-0000-4000-8000-000000000013'::uuid,'full payment completes cycle');
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000013',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),'cents','6000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date,'method','efectivo')),'f7400000-0000-4000-8000-000000000013'::uuid,'full payment replay');
reset role;
select is((select kind from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first') order by event_no desc limit 1),'settled'::text,'settlement recorded');
select is((select count(*)::integer from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first')),1,'one settlement only');
select is((select starts_on from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first')),(now() at time zone 'America/Argentina/Buenos_Aires')::date,'start is effective payment date');
select is((select expires_on from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first')),(select expires_on from cueva_private.membership_cycle_dates((now() at time zone 'America/Argentina/Buenos_Aires')::date,null,null)),'expiry uses calendar rule');
select is(cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,null),(select period_id from cycle_test_ids where name='first'),'old prepare retry after settlement returns first cycle');
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000014',jsonb_build_object('kind','reverse','student_id','f7100000-0000-4000-8000-000000000001','payment_id','f7400000-0000-4000-8000-000000000013','reason','Corrección de prueba')),'f7400000-0000-4000-8000-000000000014'::uuid,'confirmed payment reversal remains traceable');
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000014',jsonb_build_object('kind','reverse','student_id','f7100000-0000-4000-8000-000000000001','payment_id','f7400000-0000-4000-8000-000000000013','reason','Corrección de prueba')),'f7400000-0000-4000-8000-000000000014'::uuid,'reversal replay');
reset role;
select is((select kind from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first') order by event_no desc limit 1),'reopened'::text,'reversal reopens cycle');
select is(cueva_private.receipt_balance((select period_id from cycle_test_ids where name='first')),6000::numeric,'reversal restores balance');
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,(select period_id from cycle_test_ids where name='first'))$q$,'P0001',null,'no successor when first reopened');
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000015',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),'cents','6000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date,'method','efectivo')),'f7400000-0000-4000-8000-000000000015'::uuid,'replacement payment');
reset role;
select is((select kind from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first') order by event_no desc limit 1),'settled'::text,'first can settle again before successor');
insert into cycle_test_ids values('next',cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,(select period_id from cycle_test_ids where name='first')));
select is(cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,(select period_id from cycle_test_ids where name='first')),(select period_id from cycle_test_ids where name='next'),'renewal preparation replay');
select is((select due_on from public.cueva_periods where id=(select period_id from cycle_test_ids where name='next')),(select expires_on from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first') and kind='settled' order by event_no desc limit 1),'next obligation due at prior expiry');
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000016',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='next'),'cents','10000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date,'method','efectivo')),'f7400000-0000-4000-8000-000000000016'::uuid,'early renewal payment');
reset role;
select is((select kind from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='next') order by event_no desc limit 1),'settled'::text,'renewal settled');
select is((select starts_on from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='next')),(select expires_on from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first') and kind='settled' order by event_no desc limit 1),'early payment preserves coverage');
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000017',jsonb_build_object('kind','reverse','student_id','f7100000-0000-4000-8000-000000000001','payment_id','f7400000-0000-4000-8000-000000000015','reason','Corrección de prueba')),'f7400000-0000-4000-8000-000000000017'::uuid,'reverse earlier settlement with successor');
reset role;
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,(select period_id from cycle_test_ids where name='next'))$q$,'P0001',null,'earlier reopened cycle blocks new obligations');
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000018',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),'cents','6000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,'method','efectivo')),'f7400000-0000-4000-8000-000000000018'::uuid,'ledger accepts replacement with a differing effective date');
reset role;
select is((select kind from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first') order by event_no desc limit 1),'review_required'::text,'earlier reconfirmation does not rewrite successor');
select is((select kind from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='next') order by event_no desc limit 1),'settled'::text,'later historical settlement remains intact');
select throws_ok($q$select cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001'::uuid,(select period_id from cycle_test_ids where name='next'))$q$,'P0001',null,'unresolved review still blocks further obligations');
select is((select count(*)::integer from public.cueva_periods where student_id='f7100000-0000-4000-8000-000000000001'),2,'only two cycle obligations exist');
select is((select count(*)::integer from public.cueva_payments where period_id=(select period_id from cycle_test_ids where name='first')),4,'all original and replacement movements retained');
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000028',jsonb_build_object(
 'kind','reverse','student_id','f7100000-0000-4000-8000-000000000001','payment_id','f7400000-0000-4000-8000-000000000018',
 'reason','Fecha efectiva incorrecta')),'f7400000-0000-4000-8000-000000000028'::uuid,'ambiguous replacement can be reversed');
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000029',jsonb_build_object(
 'kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),
 'cents','6000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date,'method','efectivo')),
 'f7400000-0000-4000-8000-000000000029'::uuid,'equivalent replacement is recorded');
reset role;
select is((select kind from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first')
 order by event_no desc limit 1),'settled','equivalent replacement restores the prior coverage');
select ok(cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001',
 (select period_id from cycle_test_ids where name='next')) is not null,'successor chain can continue after equivalent replacement');

-- A genuinely different replacement date can be reconciled without editing money.
update cueva_private.membership_rollout set enabled=true where singleton;
create temp table cycle_granted_coverage as select period_id,event_no,starts_on,expires_on,anchor_day from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='next') and kind='settled';
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000040',jsonb_build_object('kind','reverse','student_id','f7100000-0000-4000-8000-000000000001','payment_id','f7400000-0000-4000-8000-000000000029','reason','Pago efectivo corregido')),'f7400000-0000-4000-8000-000000000040'::uuid,'reverse equivalent payment for a genuine changed-date correction');
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000041',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='first'),'cents','6000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,'method','efectivo')),'f7400000-0000-4000-8000-000000000041'::uuid,'record actual replacement date');
select is(public.cueva_membership_cycle_snapshot('f7100000-0000-4000-8000-000000000001')->>'state','review_required'::text,'real date discrepancy requires review');
reset role;
create temp table cycle_recon_preview as select public.cueva_membership_cycle_snapshot('f7100000-0000-4000-8000-000000000001')->'reconciliation' as evidence;
grant select on cycle_recon_preview to authenticated;
select is((select evidence->>'decision' from cycle_recon_preview),'preserve_granted_coverage'::text,'admin preview explicitly preserves coverage');
select is((select evidence->>'paid_on' from cycle_recon_preview),((now() at time zone 'America/Argentina/Buenos_Aires')::date-1)::text,'preview shows actual replacement date');
select ok(not has_table_privilege('authenticated','cueva_private.membership_reconciliations','INSERT'),'audit rows cannot be written by API roles');
select ok(not has_function_privilege('anon','public.cueva_membership_reconcile(uuid,uuid,uuid,text,text)','EXECUTE'),'anon cannot reconcile');
select set_config('request.jwt.claim.sub','f7200000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','f7200000-0000-4000-8000-000000000002','role','authenticated','session_id','f7300000-0000-4000-8000-000000000002')::text,true);
set local role authenticated;
select throws_ok($q$select public.cueva_membership_reconcile('f7400000-0000-4000-8000-000000000042','f7100000-0000-4000-8000-000000000001',(select period_id from cycle_test_ids where name='first'),(select evidence->>'fingerprint' from cycle_recon_preview),'Pago real verificado; conservar vigencia otorgada')$q$,'42501',null,'student cannot reconcile another membership');
reset role;
select set_config('request.jwt.claim.sub','f7200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','f7200000-0000-4000-8000-000000000001','role','authenticated','session_id','f7300000-0000-4000-8000-000000000001')::text,true);
set local role authenticated;
select throws_ok($q$select public.cueva_membership_reconcile('f7400000-0000-4000-8000-000000000042','f7100000-0000-4000-8000-000000000001',(select period_id from cycle_test_ids where name='first'),repeat('a',32),'Pago real verificado; conservar vigencia otorgada')$q$,'P0001',null,'stale or fabricated preview rejected');
select throws_ok($q$select public.cueva_membership_reconcile('f7400000-0000-4000-8000-000000000042','f7100000-0000-4000-8000-000000000004',(select period_id from cycle_test_ids where name='first'),(select evidence->>'fingerprint' from cycle_recon_preview),'Pago verificado')$q$,'42501',null,'wrong student cannot be reconciled');
select is(public.cueva_membership_reconcile('f7400000-0000-4000-8000-000000000042','f7100000-0000-4000-8000-000000000001',(select period_id from cycle_test_ids where name='first'),(select evidence->>'fingerprint' from cycle_recon_preview),'Pago real verificado; conservar vigencia otorgada'),'f7400000-0000-4000-8000-000000000042'::uuid,'admin resolves real changed date without reverse or fabricated payment');
select is(public.cueva_membership_reconcile('f7400000-0000-4000-8000-000000000042','f7100000-0000-4000-8000-000000000001',(select period_id from cycle_test_ids where name='first'),(select evidence->>'fingerprint' from cycle_recon_preview),'Pago real verificado; conservar vigencia otorgada'),'f7400000-0000-4000-8000-000000000042'::uuid,'reconciliation retry returns the same operation');
select throws_ok($q$select public.cueva_membership_reconcile('f7400000-0000-4000-8000-000000000042','f7100000-0000-4000-8000-000000000001',(select period_id from cycle_test_ids where name='first'),(select evidence->>'fingerprint' from cycle_recon_preview),'Motivo diferente')$q$,'23505',null,'same key with changed reason fails');
select throws_ok($q$select public.cueva_membership_reconcile('f7400000-0000-4000-8000-000000000043','f7100000-0000-4000-8000-000000000001',(select period_id from cycle_test_ids where name='first'),(select evidence->>'fingerprint' from cycle_recon_preview),'Pago real verificado; conservar vigencia otorgada')$q$,'P0001',null,'old preview cannot append a second settlement');
reset role;
select is((select count(*)::integer from cueva_private.membership_reconciliations where period_id=(select period_id from cycle_test_ids where name='first')),1,'one audited reconciliation');
select is((select paid_on from public.cueva_payments where id='f7400000-0000-4000-8000-000000000041'),(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,'real payment date unchanged');
select is(cueva_private.receipt_balance((select period_id from cycle_test_ids where name='first')),0::numeric,'no new balance or debt');
select ok(exists(select 1 from cueva_private.membership_cycle_events e join cycle_granted_coverage g using(event_no,period_id,starts_on,expires_on,anchor_day) where e.kind='settled'),'existing successor coverage is unchanged');
select is((select kind from cueva_private.membership_cycle_events where period_id=(select period_id from cycle_test_ids where name='first') order by event_no desc limit 1),'settled'::text,'reconciled cycle is settled');
select is(public.cueva_membership_cycle_snapshot('f7100000-0000-4000-8000-000000000001')->>'state','open'::text,'existing successor is available again');
insert into cycle_test_ids select 'third',c.period_id from cueva_private.membership_cycles c where c.previous_period_id=(select period_id from cycle_test_ids where name='next');
set local role authenticated;
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000044',jsonb_build_object('kind','payment','student_id','f7100000-0000-4000-8000-000000000001','period_id',(select period_id from cycle_test_ids where name='third'),'cents','10000','paid_on',(now() at time zone 'America/Argentina/Buenos_Aires')::date,'method','efectivo')),'f7400000-0000-4000-8000-000000000044'::uuid,'subsequent payment still settles correctly');
reset role;
select ok(cueva_private.membership_prepare_cycle('f7100000-0000-4000-8000-000000000001',(select period_id from cycle_test_ids where name='third')) is not null,'a genuinely new renewal can open after reconciliation');
update cueva_private.membership_rollout set enabled=false where singleton;

-- B2 exercises the actual API privileges and the rollout boundary.
select ok(not has_function_privilege('anon','public.cueva_membership_open(uuid,uuid)','EXECUTE'),'visitor cannot open a quota');
select ok(not has_table_privilege('authenticated','cueva_private.membership_due_adjustments','INSERT'),'authenticated cannot insert corrections directly');
select set_config('request.jwt.claim.sub','f7200000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','f7200000-0000-4000-8000-000000000002','role','authenticated','session_id','f7300000-0000-4000-8000-000000000002')::text,true);
set local role authenticated;
select is(public.cueva_membership_cycle_snapshot(null),null::jsonb,'feature off keeps legacy read');
select throws_ok($q$select public.cueva_membership_open(null,null)$q$,'P0001',null,'feature off prevents opening');
reset role;
update cueva_private.membership_rollout set enabled=true where singleton;
set local role authenticated;
select is(public.cueva_membership_open(null,null),(select period_id from cycle_test_ids where name='own'),'student opens or recovers own first quota');
select is(public.cueva_membership_cycle_snapshot(null)->>'state','open','student read returns own payable quota');
select throws_ok($q$select public.cueva_membership_cycle_snapshot('f7100000-0000-4000-8000-000000000001')$q$,'42501',null,'student cannot read another quota');
select throws_ok($q$select public.cueva_membership_open('f7100000-0000-4000-8000-000000000001',null)$q$,'42501',null,'student cannot open another quota');
select throws_ok($q$select public.cueva_membership_cash_payment(null,'f7100000-0000-4000-8000-000000000004',null,'10000',current_date)$q$,'42501',null,'student cannot register cash');
reset role;
select is(cueva_private.receipt_check('f7100000-0000-4000-8000-000000000004',
 'f7200000-0000-4000-8000-000000000002',(select period_id from cycle_test_ids where name='own'),
 'f7400000-0000-4000-8000-000000000021','image/png',16,repeat('a',64),false),
 'eligible','first quota is eligible for the existing receipt reservation');
create temp table cycle_upload as select public.cueva_receipt_reserve(
 'f7200000-0000-4000-8000-000000000002','f7300000-0000-4000-8000-000000000002',
 (select period_id from cycle_test_ids where name='own'),'f7400000-0000-4000-8000-000000000021',
 'image/png',16,repeat('a',64),null,false) as lease;
select is((select lease->>'status' from cycle_upload),'reserved','first quota reserves private receipt upload');
insert into storage.objects(bucket_id,name) select 'cueva-payment-receipts',lease->>'path' from cycle_upload;
select is(public.cueva_receipt_submit(
 'f7200000-0000-4000-8000-000000000002','f7300000-0000-4000-8000-000000000002',
 (select period_id from cycle_test_ids where name='own'),'f7400000-0000-4000-8000-000000000021',
 'image/png',16,repeat('a',64),(select (lease->>'id')::uuid from cycle_upload)),
 'f7400000-0000-4000-8000-000000000021'::uuid,'first proof is submitted without a manually created period');
select is((public.cueva_membership_cycle_snapshot(null)->>'expires_on'),null::text,'pending proof is not coverage');

select set_config('request.jwt.claim.sub','f7200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims',jsonb_build_object('sub','f7200000-0000-4000-8000-000000000001','role','authenticated','session_id','f7300000-0000-4000-8000-000000000001')::text,true);
set local role authenticated;
select is(public.cueva_receipt_review('f7400000-0000-4000-8000-000000000021',
 'f7400000-0000-4000-8000-000000000026','approve','4000',
 date_trunc('month',now() at time zone 'America/Argentina/Buenos_Aires')::date-1,'transferencia',null,null),
 'approved','admin approves a partial amount against the cycle');
select is((public.cueva_membership_cycle_snapshot('f7100000-0000-4000-8000-000000000004')->>'expires_on'),
 null::text,'approved partial payment still does not extend membership');
select is(public.cueva_membership_cash_payment('f7400000-0000-4000-8000-000000000022',
 'f7100000-0000-4000-8000-000000000004',null,'6000',
 date_trunc('month',now() at time zone 'America/Argentina/Buenos_Aires')::date-1),
 'f7400000-0000-4000-8000-000000000022'::uuid,'cash opens or reuses the quota and settles with the effective date');
select is(public.cueva_membership_cash_payment('f7400000-0000-4000-8000-000000000022',
 'f7100000-0000-4000-8000-000000000004',null,'6000',
 date_trunc('month',now() at time zone 'America/Argentina/Buenos_Aires')::date-1),
 'f7400000-0000-4000-8000-000000000022'::uuid,'cash replay does not renew twice');
reset role;
insert into cycle_test_ids values('correction', 'f7400000-0000-4000-8000-000000000025');
create temp table cycle_correction_dates as
select e.expires_on as previous_due,date_trunc('month',now() at time zone 'America/Argentina/Buenos_Aires')::date+1 as corrected
from cueva_private.membership_cycle_events e where e.period_id=(select period_id from cycle_test_ids where name='own');
grant select on cycle_correction_dates to authenticated;
set local role authenticated;
select is(public.cueva_membership_adjust_due((select period_id from cycle_test_ids where name='correction'),
 'f7100000-0000-4000-8000-000000000004',(select period_id from cycle_test_ids where name='own'),
 (select previous_due from cycle_correction_dates),(select corrected from cycle_correction_dates),'Corrección sintética'),
 (select period_id from cycle_test_ids where name='correction'),'authorized correction records a new audited expiry');
select is(public.cueva_membership_adjust_due((select period_id from cycle_test_ids where name='correction'),
 'f7100000-0000-4000-8000-000000000004',(select period_id from cycle_test_ids where name='own'),
 (select previous_due from cycle_correction_dates),(select corrected from cycle_correction_dates),'Corrección sintética'),
 (select period_id from cycle_test_ids where name='correction'),'identical expiry correction is idempotent');
select throws_ok($q$select public.cueva_billing_write('f7400000-0000-4000-8000-000000000023',jsonb_build_object(
 'kind','period','student_id','f7100000-0000-4000-8000-000000000004',
 'month',to_char((now() at time zone 'America/Argentina/Buenos_Aires')::date,'YYYY-MM')))$q$,'P0001',null,
 'legacy writer cannot add a calendar period to an enrolled student');
reset role;
insert into cycle_test_ids values('prepared_successor',public.cueva_membership_open(
 'f7100000-0000-4000-8000-000000000004',(select period_id from cycle_test_ids where name='own')));
select is((select count(*)::integer from public.cueva_periods
 where student_id='f7100000-0000-4000-8000-000000000004' and renewal_cycle
   and month=date_trunc('month',now() at time zone 'America/Argentina/Buenos_Aires')::date),
 2,'same-month renewal can coexist with earlier cycle without a duplicate obligation');
select is((select count(*)::integer from cueva_private.membership_cycle_events e
  where e.period_id=(select period_id from cycle_test_ids where name='own') and e.kind='settled'),1,'exactly one settlement exists');
select is((select due_on from public.cueva_periods where id=(select period_id from cycle_test_ids where name='prepared_successor')),
 (select corrected from cycle_correction_dates),'successor uses the audited expiry without rewriting history');
set local role authenticated;
select throws_ok($q$select public.cueva_membership_adjust_due('f7400000-0000-4000-8000-000000000024',
 'f7100000-0000-4000-8000-000000000004',(select period_id from cycle_test_ids where name='own'),
 current_date,current_date+1,'Corrección sintética')$q$,'P0001',null,'correction with existing successor requires review');
select is(public.cueva_membership_cycle_snapshot('f7100000-0000-4000-8000-000000000004')->>'state','open',
 'opened successor is returned to admin with prior confirmed coverage');
select is(public.cueva_billing_write('f7400000-0000-4000-8000-000000000031',jsonb_build_object(
 'kind','reverse','student_id','f7100000-0000-4000-8000-000000000004','payment_id','f7400000-0000-4000-8000-000000000022',
 'reason','Conservar comprobante durante la revisión')),'f7400000-0000-4000-8000-000000000031'::uuid,
 'a settled cycle with a successor can be reversed with audit');
select is(public.cueva_membership_cycle_snapshot('f7100000-0000-4000-8000-000000000004')->>'state','review_required',
 'ambiguity blocks coverage and new opens');
select is(jsonb_array_length(public.cueva_membership_cycle_snapshot('f7100000-0000-4000-8000-000000000004')->'history'),2,
 'review keeps both cycles readable');
select ok(exists(select 1 from jsonb_array_elements(public.cueva_membership_cycle_snapshot('f7100000-0000-4000-8000-000000000004')->'history') h
 cross join lateral jsonb_array_elements(h->'receipts') r where r->>'id'='f7400000-0000-4000-8000-000000000021'),
 'review preserves the student receipt reference on its original quota');
reset role;
select * from finish();
rollback;
