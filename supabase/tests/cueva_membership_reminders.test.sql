begin;
select plan(24);

create temp table membership_notice_fixture as
select offsets.days,gen_random_uuid() as student,gen_random_uuid() as member,
  gen_random_uuid() as cycle,gen_random_uuid() as successor,
  (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date as today
from (values (3),(0),(-1),(4),(10)) offsets(days);
grant select on membership_notice_fixture to service_role;

insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
select member,'authenticated','authenticated',member::text||'@example.test',now(),now(),now()
from membership_notice_fixture;
insert into public.cueva_profiles(user_id,role)
select member,'alumno' from membership_notice_fixture;
insert into cueva_private.access_state(user_id,ready,session_not_before)
select member,true,now()-interval '1 minute' from membership_notice_fixture;
insert into public.cueva_students(id,first_name,last_name,email,joined_on,active)
select student,'Prueba','Vigencia',member::text||'@example.test',today-90,days<>10 from membership_notice_fixture;
insert into public.cueva_student_invitations(student_id,email,user_id,state,lease,requested_by)
select f.student,s.email,f.member,'sent',gen_random_uuid(),f.member
from membership_notice_fixture f join public.cueva_students s on s.id=f.student;
insert into public.cueva_prices(id,effective_month,cents,actor)
select '9ee10000-1000-4000-8000-100000000001',date '1901-01-01',10000,member
from membership_notice_fixture where days=3;
insert into public.cueva_periods(id,student_id,month,due_on,cents,price_id,actor,renewal_cycle)
select cycle,student,date_trunc('month',(today-60)::timestamp)::date,today-60,10000,
  '9ee10000-1000-4000-8000-100000000001',member,true from membership_notice_fixture;
insert into cueva_private.membership_cycles(period_id,student_id)
select cycle,student from membership_notice_fixture;
insert into public.cueva_payments(id,period_id,cents,paid_on,method,actor)
select gen_random_uuid(),cycle,10000,today-60,'efectivo',member from membership_notice_fixture;
insert into cueva_private.membership_due_adjustments(operation_id,period_id,settlement_no,previous_due,corrected_due,reason,actor)
select gen_random_uuid(),f.cycle,e.event_no,e.expires_on,f.today+case when f.days=10 then 0 else f.days end,
  'Ajuste sintético para ventana local',f.member
from membership_notice_fixture f join cueva_private.membership_cycle_events e on e.period_id=f.cycle;
update public.cueva_notification_preferences p set push_enabled=false
from membership_notice_fixture f where p.student_id=f.student and f.days=-1;
update public.cueva_notification_settings set send_time=time '00:00' where singleton;
select ok(not has_function_privilege('authenticated','public.cueva_prepare_membership_reminders()','EXECUTE'),
  'members cannot prepare deliveries');
select ok(not has_function_privilege('anon','public.cueva_membership_reminder_context(uuid)','EXECUTE'),
  'visitors cannot see a reminder recipient');
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.cueva_prepare_membership_reminders(),0,'flag off prepares nothing');
reset role;
update cueva_private.membership_rollout set enabled=true where singleton;
set local role service_role;
select is(public.cueva_prepare_membership_reminders(),8,'three exact local-day offsets and two channels for the opted-out member');
select results_eq($$select n.reminder_days::integer from public.cueva_notifications n
  join membership_notice_fixture f on f.cycle=n.period_id order by n.reminder_days$$,
  $$values (-1),(0),(3)$$,'only the three intended offsets exist');
select ok((select bool_and(n.due_on=f.today+1 and n.membership_due_on=f.today+f.days)
  from public.cueva_notifications n join membership_notice_fixture f on f.cycle=n.period_id),
  'cutoff is midnight after each event, separate from actual membership expiry');
select is(public.cueva_prepare_membership_reminders(),0,'repeated scheduling cannot duplicate events or deliveries');
select is((select count(*)::integer from public.cueva_notifications n
  join membership_notice_fixture f on f.cycle=n.period_id where f.days=10),0,'inactive member is excluded');
select is((select count(*)::integer from public.cueva_notifications_worker_snapshot() s
  join membership_notice_fixture f on f.cycle=s.period_id),0,'legacy planner does not generate old offsets for renewals');
select is((select c.balance_cents from public.cueva_notifications n
  join membership_notice_fixture f on f.cycle=n.period_id
  cross join lateral public.cueva_membership_reminder_context(n.id) c where f.days=-1),
  '0','expiry without an opened successor does not invent debt');
create temp table membership_notice_claim as
select n.reminder_days,claim.* from public.cueva_claim_notification_deliveries(25,300) claim
join public.cueva_notifications n on n.id=claim.notification_id
join membership_notice_fixture f on f.cycle=n.period_id;
select is((select count(*)::integer from membership_notice_claim where channel='email'),3,
  'the existing lease RPC claims email on all three dates, including on and after expiry');
reset role;
update auth.users u set email='current-'||u.email
from membership_notice_fixture f where u.id=f.member and f.days=-1;
set local role service_role;
select is((select result.destination_email from membership_notice_claim c
  cross join lateral public.cueva_mark_membership_email_started(c.delivery_id,c.lease_token) result
  where c.reminder_days=-1 and c.channel='email' and result.started),
  (select 'current-'||member::text||'@example.test' from membership_notice_fixture where days=-1),
  'provider-start uses the synchronized confirmed address after the claim');
reset role;

insert into public.cueva_periods(id,student_id,month,due_on,cents,price_id,actor,renewal_cycle)
select successor,student,date_trunc('month',today::timestamp)::date,today+days,10000,
  '9ee10000-1000-4000-8000-100000000001',member,true from membership_notice_fixture where days in (0,3);
insert into cueva_private.membership_cycles(period_id,student_id,previous_period_id)
select successor,student,cycle from membership_notice_fixture where days in (0,3);
insert into public.cueva_payment_receipts(id,student_id,period_id,submitted_by,object_path,media_type,file_size,file_hash)
select gen_random_uuid(),student,successor,member,'membership-notice-test/'||student,'image/png',100,repeat('a',64)
from membership_notice_fixture where days=0;
insert into public.cueva_payments(id,period_id,cents,paid_on,method,actor)
select gen_random_uuid(),successor,10000,today,'efectivo',member from membership_notice_fixture where days=3;

set local role service_role;
select is((select result.started from membership_notice_claim c
  cross join lateral public.cueva_mark_notification_delivery_started_with_balance(c.delivery_id,c.lease_token) result
  where c.reminder_days=0 and c.channel='email'),false,'proof received after claiming stops the provider');
select is((select result.started from membership_notice_claim c
  cross join lateral public.cueva_mark_notification_delivery_started_with_balance(c.delivery_id,c.lease_token) result
  where c.reminder_days=3 and c.channel='email'),false,'settlement after claiming stops the provider');
select is((select n.cancellation_reason from public.cueva_notifications n
  join membership_notice_fixture f on f.cycle=n.period_id where f.days=3),
  'renewal_no_longer_due','approved renewal cancels the old event with its reason');
select is((select d.attempt_count::integer from public.cueva_notification_deliveries d
  join membership_notice_claim c on c.delivery_id=d.id where c.reminder_days=0 and c.channel='email'),
  0,'a lease blocked by a pending receipt has not attempted a provider');
select is(public.cueva_prepare_membership_reminders(),0,'pending receipt and confirmed renewal create no new events');
update public.cueva_notification_deliveries d
set status='pending',attempt_count=0,next_attempt_at=clock_timestamp(),lease_token=null,lease_expires_at=null
from membership_notice_claim c where d.id=c.delivery_id and c.reminder_days=-1 and c.channel='internal';
select is((select renewed.delivery_id from public.cueva_claim_notification_deliveries(1,300) renewed),
  (select c.delivery_id from membership_notice_claim c where c.reminder_days=-1 and c.channel='internal'),
  'a held older delivery cannot take the only slot from an eligible student');
reset role;
update public.cueva_payment_receipts r set state='rejected',resolved_at=now(),resolved_by=f.member,
  review_operation=gen_random_uuid(),review_input='{}',rejection_reason='Prueba sintética'
from membership_notice_fixture f where f.days=0 and r.period_id=f.successor;
set local role service_role;
select is((select count(*)::integer from public.cueva_claim_notification_deliveries(25,300) renewed
  join membership_notice_claim c on c.delivery_id=renewed.delivery_id
  where c.reminder_days=0 and c.channel='email' and renewed.lease_token<>c.lease_token),
  1,'rejection restores the same delivery within the local day under a new lease');
reset role;

insert into public.cueva_notifications(id,period_id,reminder_days,due_on,scheduled_at,membership_due_on)
select '9ee10000-1000-4000-8000-100000000002',cycle,3,today+2,now()+interval '1 day',today+4
from membership_notice_fixture where days=4;
insert into public.cueva_notification_deliveries(notification_id,channel,next_attempt_at)
values ('9ee10000-1000-4000-8000-100000000002','email',now()+interval '1 day');
update cueva_private.membership_due_adjustments a set corrected_due=f.today+3
from membership_notice_fixture f where a.period_id=f.cycle and f.days=4;
select is((select reason from cueva_private.guard_notification_period('9ee10000-1000-4000-8000-100000000002')),
  'renewal_due_changed','provider rejects a superseded membership date');
set local role service_role;
select is(public.cueva_prepare_membership_reminders(),3,'corrected date restores never-started channels');
select is((select n.membership_due_on from public.cueva_notifications n where n.id='9ee10000-1000-4000-8000-100000000002'),
  (select today+3 from membership_notice_fixture where days=4),'corrected event keeps exactly the same identity');
reset role;
insert into public.cueva_notifications(period_id,reminder_days,due_on,scheduled_at,membership_due_on)
select cycle,0,today,now()-interval '1 day',today-1 from membership_notice_fixture where days=-1;
set local role service_role;
do $$begin perform public.cueva_prepare_membership_reminders(); end$$;
select is((select n.cancellation_reason from public.cueva_notifications n
  join membership_notice_fixture f on f.cycle=n.period_id where f.days=-1 and n.reminder_days=0),
  'due_date_passed','missed windows are closed without backfilling');
reset role;
update cueva_private.membership_rollout set paused=true where singleton;
set local role service_role;
select is(public.cueva_prepare_membership_reminders(),0,'pause disables renewal scheduling');
reset role;
select * from finish();
rollback;
