begin;
select plan(20);

create temp table transition_fixture as
select scenario,gen_random_uuid() as student,gen_random_uuid() as period_id,
  gen_random_uuid() as payment,gen_random_uuid() as operation,
  date_trunc('month',(current_date-45)::timestamp)::date as month
from (values ('no_period'),('unpaid'),('settled'),('partial'),('pending'),('reversed'),
  ('multiple'),('inactive'),('adjusted'),('ambiguous')) cases(scenario);
grant select on transition_fixture to authenticated;

insert into auth.users(id,aud,role,email,created_at,updated_at)
values ('9ee20000-1000-4000-8000-100000000001','authenticated','authenticated','transition-admin@example.test',now(),now()),
  ('9ee20000-1000-4000-8000-100000000002','authenticated','authenticated','transition-member@example.test',now(),now());
insert into public.cueva_profiles(user_id,role)
values ('9ee20000-1000-4000-8000-100000000001','admin'),('9ee20000-1000-4000-8000-100000000002','alumno');
insert into auth.sessions(id,user_id,created_at,updated_at)
values ('9ee20000-2000-4000-8000-100000000001','9ee20000-1000-4000-8000-100000000001',now(),now()),
  ('9ee20000-2000-4000-8000-100000000002','9ee20000-1000-4000-8000-100000000002',now(),now());
insert into cueva_private.access_state(user_id,ready,session_not_before)
values ('9ee20000-1000-4000-8000-100000000001',true,now()-interval '1 minute'),
  ('9ee20000-1000-4000-8000-100000000002',true,now()-interval '1 minute');
insert into public.cueva_students(id,first_name,last_name,email,joined_on,active)
select student,'Prueba','Transición',scenario||'-transition@example.test',date '2020-01-15',scenario<>'inactive'
from transition_fixture;
insert into public.cueva_prices(id,effective_month,cents,actor)
values ('9ee20000-3000-4000-8000-100000000001',date '1901-01-01',10000,'9ee20000-1000-4000-8000-100000000001');
insert into public.cueva_periods(id,student_id,month,due_on,cents,price_id,actor)
select period_id,student,month,month+case when scenario='adjusted' then 15 else 14 end,10000,
  '9ee20000-3000-4000-8000-100000000001','9ee20000-1000-4000-8000-100000000001'
from transition_fixture where scenario<>'no_period';
insert into public.cueva_periods(id,student_id,month,due_on,cents,price_id,actor)
select gen_random_uuid(),student,(month-interval '1 month')::date,(month-interval '1 month')::date+14,10000,
  '9ee20000-3000-4000-8000-100000000001','9ee20000-1000-4000-8000-100000000001'
from transition_fixture where scenario='multiple';
insert into public.cueva_payments(id,period_id,cents,paid_on,method,actor)
select payment,period_id,case when scenario in ('partial','settled') then 4000 else 10000 end,
  case when scenario='ambiguous' then date '2019-12-15' else month+18 end,'efectivo',
  '9ee20000-1000-4000-8000-100000000001'
from transition_fixture where scenario in ('settled','partial','reversed','adjusted','ambiguous');
insert into public.cueva_payments(id,period_id,cents,paid_on,method,actor)
select gen_random_uuid(),period_id,6000,month+19,'transferencia','9ee20000-1000-4000-8000-100000000001'
from transition_fixture where scenario='settled';
insert into public.cueva_reversals(id,payment_id,reason,actor)
select gen_random_uuid(),payment,'Anulación sintética','9ee20000-1000-4000-8000-100000000001'
from transition_fixture where scenario='reversed';
insert into public.cueva_payment_receipts(id,student_id,period_id,submitted_by,object_path,media_type,file_size,file_hash)
select gen_random_uuid(),student,period_id,'9ee20000-1000-4000-8000-100000000002','transition-test/'||student,
  'image/png',100,repeat('a',64) from transition_fixture where scenario='pending';

select ok(not has_function_privilege('anon','public.cueva_membership_legacy_preview(uuid)','EXECUTE'),
  'anonymous role has no preview grant');
select ok(not has_table_privilege('authenticated','cueva_private.membership_legacy_adoptions','INSERT'),
  'session roles cannot forge audit evidence');
select throws_ok($q$update public.cueva_periods set renewal_cycle=true where id=
  (select period_id from transition_fixture where scenario='unpaid')$q$,'P0001',null,'marker cannot change without adoption');
select set_config('request.jwt.claim.sub','9ee20000-1000-4000-8000-100000000002',true);
select set_config('request.jwt.claims','{"role":"authenticated","sub":"9ee20000-1000-4000-8000-100000000002","session_id":"9ee20000-2000-4000-8000-100000000002"}',true);
set local role authenticated;
select throws_ok($q$select public.cueva_membership_legacy_preview(student) from transition_fixture where scenario='settled'$q$,
  '42501',null,'student cannot read a transition decision');
select throws_ok($q$select public.cueva_membership_adopt_legacy(operation,student,period_id,repeat('a',32))
  from transition_fixture where scenario='settled'$q$,'42501',null,'student cannot adopt a quota');
reset role;

select set_config('request.jwt.claim.sub','9ee20000-1000-4000-8000-100000000001',true);
select set_config('request.jwt.claims','{"role":"authenticated","sub":"9ee20000-1000-4000-8000-100000000001","session_id":"9ee20000-2000-4000-8000-100000000001"}',true);
set local role authenticated;
select results_eq($$select scenario,public.cueva_membership_legacy_preview(student)->>'state'
  from transition_fixture order by scenario$$,
  $$values ('adjusted'::text,'adjusted_due'::text),('ambiguous','ambiguous_date'),('inactive','inactive'),
  ('multiple','multiple_periods'),('no_period','no_period'),('partial','unsettled_balance'),
  ('pending','pending_receipt'),('reversed','reversed'),('settled','adoptable'),('unpaid','unpaid')$$,
  'all historical scenarios are classified without creating an obligation');
create temp table transition_preview as
select f.*,public.cueva_membership_legacy_preview(student) as evidence
from transition_fixture f where scenario='settled';
select is((select evidence->>'paid_on' from transition_preview),
  (select (month+19)::text from transition_preview),'coverage uses the last effective confirmed payment date');
select is((select public.cueva_membership_legacy_preview(student)->>'enabled' from transition_preview),
  'false','read-only preview is safe while adoption is disabled');
select throws_ok($q$select public.cueva_membership_adopt_legacy(operation,student,period_id,evidence->>'fingerprint')
  from transition_preview$q$,'P0001',null,'flag must be enabled for adoption');
reset role;
update cueva_private.membership_rollout set enabled=true where singleton;
set local role authenticated;
select throws_ok($q$select public.cueva_membership_adopt_legacy(operation,student,period_id,repeat('a',32))
  from transition_preview$q$,'P0001',null,'stale evidence is rejected');
select throws_ok($q$select public.cueva_membership_adopt_legacy(operation,student,period_id,repeat('a',32))
  from transition_fixture where scenario='partial'$q$,'P0001',null,'a partially paid period cannot seed coverage');
select is((select public.cueva_membership_adopt_legacy(operation,student,period_id,evidence->>'fingerprint') from transition_preview),
  (select operation from transition_preview),'admin adopts the exact preexisting paid period');
select is((select public.cueva_membership_adopt_legacy(operation,student,period_id,evidence->>'fingerprint') from transition_preview),
  (select operation from transition_preview),'exact replay does not create another event');
select is((select public.cueva_membership_cycle_snapshot(student)->>'expires_on' from transition_preview),
  (select evidence->>'expires_on' from transition_preview),'snapshot shows the adopted expiry');
reset role;

select is((select count(*)::integer from public.cueva_periods p join transition_fixture f on f.student=p.student_id),
  10,'no obligations were created by preview, refusal or adoption');
select is((select count(*)::integer from public.cueva_payments p join transition_fixture f on f.period_id=p.period_id),
  6,'all ledger movements remain');
select is((select p.due_on from public.cueva_periods p join transition_fixture f on f.period_id=p.id where f.scenario='settled'),
  (select month+14 from transition_fixture where scenario='settled'),'historical calendar date was not rewritten');
select is((select count(*)::integer from cueva_private.membership_legacy_adoptions a
  join transition_fixture f on f.period_id=a.period_id),1,'only one private audit record');
select is((select count(*)::integer from cueva_private.membership_cycle_events e
  join transition_fixture f on f.period_id=e.period_id),1,'only one settlement points to existing ledger evidence');
update cueva_private.membership_rollout set paused=true where singleton;
set local role authenticated;
select is((select public.cueva_membership_cycle_snapshot(student)->>'expires_on' from transition_preview),
  (select evidence->>'expires_on' from transition_preview),'pause leaves adopted coverage readable');
reset role;
select * from finish();
rollback;
