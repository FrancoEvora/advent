-- LOCAL ONLY: isolated PostgreSQL with a stubbed IA dispatch function.
-- The control case intentionally exercises the existing queue for other sources.
-- Never run this fixture suite against a hosted project.
do $guard$ begin
  if current_setting('app.broker_lead_registration_test',true) is distinct from 'isolated' then
    raise exception 'This test requires the isolated broker lead test harness.';
  end if;
end $guard$;

begin;

insert into public.organization_members(organization_id,user_id,role,active) values
('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','corretor',true),
('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002','corretor',true),
('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000003','corretor',false),
('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000004','admin',true),
('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000005','corretor',true);
insert into public.projects(id,organization_id,code,name,active) values
('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','TEST-A','Synthetic project A',true),
('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','TEST-B','Synthetic project B',true),
('30000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','TEST-I','Synthetic inactive project',false);
insert into public.crm_pipelines(id,organization_id,name,pipeline_type,is_default,active) values
('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Synthetic sales','vendas',true,true);
insert into public.crm_stages(id,organization_id,pipeline_id,name,code,position,probability,sla_hours,active) values
('50000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','New lead','novo',1,5,1,true);

-- Existing records are synthetic fixtures. Runtime is enabled only after them.
insert into public.crm_records(id,organization_id,project_id,person_name,phone,email,broker_user_id,owner_user_id,record_status,team_id) values
('60000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Foreign lead','+5562999990010','foreign@example.test','20000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','aberta',null),
('60000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Owned lead','(62) 99999-0011','own@example.test','20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','aberta',null),
('60000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Unassigned lead','+5562999990012',null,null,null,'aberta',null),
('60000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Archived lead','+5562999990013',null,'20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','arquivada',null),
('60000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Visible team foreign lead','+5562999990014',null,'20000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','aberta','90000000-0000-4000-8000-000000000001'),
('60000000-0000-4000-8000-000000000006','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Owned legacy lead','+5562999990015',null,null,'20000000-0000-4000-8000-000000000001','aberta',null),
('60000000-0000-4000-8000-000000000007','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Unassigned team lead','+5562999990016',null,null,null,'aberta','90000000-0000-4000-8000-000000000001'),
('60000000-0000-4000-8000-000000000008','10000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000002','Other organization lead','+5562999990099',null,'20000000-0000-4000-8000-000000000005','20000000-0000-4000-8000-000000000005','aberta',null);
insert into public.contacts(id,organization_id,contact_type,name,phone,email) values
('70000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','cliente','Synthetic canonical contact','+5562999990018','canonical@example.test');
insert into public.crm_contact_identities(organization_id,contact_id,identity_type,normalized_value) values
('10000000-0000-4000-8000-000000000001','70000000-0000-4000-8000-000000000001','phone','+5562999990019');
insert into public.crm_records(id,organization_id,project_id,person_name,contact_id,broker_user_id,owner_user_id,record_status) values
('60000000-0000-4000-8000-000000000009','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Foreign canonical record','70000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','aberta');
insert into crm_private.ai_runtime_settings(organization_id,enabled,mode,openai_api_key_vault_id) values
('10000000-0000-4000-8000-000000000001',true,'shadow','80000000-0000-4000-8000-000000000001');

do $test$
declare
  org constant uuid := '10000000-0000-4000-8000-000000000001';
  project constant uuid := '30000000-0000-4000-8000-000000000001';
  broker constant uuid := '20000000-0000-4000-8000-000000000001';
  request_id uuid := gen_random_uuid();
  result jsonb; retry jsonb; saved public.crm_records;
  rejected boolean; variant text; actor uuid; phone text;
  before_count bigint; original_name text; original_broker uuid;
  conflict_message constant text := 'Não foi possível concluir este cadastro. Confira os dados ou solicite apoio da gestão comercial.';
begin
  assert not has_function_privilege('anon','public.create_broker_lead(uuid,uuid,text,text,uuid,text,text)','execute'),'Anonymous RPC access was granted';
  assert not has_function_privilege('anon','private.create_broker_lead(uuid,uuid,text,text,uuid,text,text)','execute'),'Anonymous private access was granted';
  assert not (select prosecdef from pg_proc where oid='public.create_broker_lead(uuid,uuid,text,text,uuid,text,text)'::regprocedure),'Public RPC must remain security invoker';
  assert (select prosecdef from pg_proc where oid='private.create_broker_lead(uuid,uuid,text,text,uuid,text,text)'::regprocedure),'Private implementation must enforce privileged writes';
  assert private.broker_lead_phone_key('(62) 99999-0010')=private.broker_lead_phone_key('+55 62 9999-0010'),'Brazilian mobile variants differ';
  assert private.broker_lead_phone_key('062999990010')=private.broker_lead_phone_key('005562999990010'),'Trunk and international forms differ';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',broker,'role','authenticated')::text,true);
  set local role authenticated;
  result:=public.create_broker_lead(org,project,'  Synthetic   new lead  ','(62) 99999-0001',request_id,'New@Example.Test');
  retry:=public.create_broker_lead(org,project,'Synthetic new lead','+55 62 99999-0001',request_id,'new@example.test');
  assert result->>'id'=request_id::text and result->'created'='true'::jsonb,'New lead was not returned';
  assert retry->>'id'=request_id::text and retry->'idempotent'='true'::jsonb and retry->'created'='false'::jsonb,'Retry did not recover the same own lead';
  select * into strict saved from public.crm_records where id=request_id;
  assert saved.broker_user_id=broker and saved.owner_user_id=broker and saved.created_by=broker,'Identity was not assigned from auth.uid';
  assert saved.organization_id=org and saved.project_id=project and saved.record_status='aberta' and saved.stage='novo','Lead scope or initial funnel is wrong';
  assert saved.phone='+5562999990001' and saved.email='new@example.test' and saved.person_name='Synthetic new lead','Canonical input normalization failed';
  assert saved.source='Corretor' and saved.source_channel='broker_manual','Manual broker origin missing';
  assert saved.campaign_id is null and saved.contact_id is null and saved.team_id is null and saved.sdr_user_id is null,'Client gained unrelated attribution or assignment';
  assert not exists(select 1 from public.crm_records where id='60000000-0000-4000-8000-000000000001'),'Foreign lead leaked through RLS';
  rejected:=false;
  begin
    insert into public.crm_records(organization_id,project_id,person_name,broker_user_id,owner_user_id)
    values(org,project,'Direct insert',broker,broker);
  exception when insufficient_privilege then rejected:=true;
  end;
  assert rejected,'Direct table INSERT was unlocked for the broker';
  rejected:=false;
  begin
    update public.crm_records set broker_user_id='20000000-0000-4000-8000-000000000002' where id=request_id;
  exception when insufficient_privilege then rejected:=true;
  end;
  assert rejected,'Direct reassignment was unlocked for the broker';
  reset role;
  assert (select count(*) from public.audit_logs where action='broker_lead_created' and entity_id=request_id::text)=1,'Retry duplicated the creation audit';
  assert (select count(*) from public.crm_opportunity_events where crm_record_id=request_id and actor_type='human' and actor_user_id=broker)=2,'Existing human history triggers were lost';
  assert not exists(select 1 from public.crm_ai_jobs where crm_record_id=request_id),'Broker registration enqueued IA outreach';
  assert not exists(select 1 from private.test_dispatch_calls),'Broker registration dispatched the worker';

  set local role authenticated;
  result:=public.create_broker_lead(org,project,'Different input name','+55 62 9999-0011',gen_random_uuid(),'own@example.test');
  assert result->>'id'='60000000-0000-4000-8000-000000000002' and result->'duplicate'='true'::jsonb and result->'created'='false'::jsonb,'Own duplicate was not recovered';
  result:=public.create_broker_lead(org,project,'Legacy duplicate','62 99999-0015',gen_random_uuid());
  assert result->>'id'='60000000-0000-4000-8000-000000000006','Owned legacy lead was not recovered';
  foreach phone in array array['(62) 9999-0010','62 99999-0012','62 99999-0013','62 99999-0014','62 99999-0016','62 99999-0018','62 9999-0019'] loop
    rejected:=false;
    begin
      perform public.create_broker_lead(org,project,'Conflict must stay private',phone,gen_random_uuid());
    exception when raise_exception then
      rejected:=true; assert sqlerrm=conflict_message,'Conflict exposed private lead details';
    end;
    assert rejected,'Foreign, unassigned, archived or canonical duplicate was accepted';
  end loop;
  foreach variant in array array['foreign@example.test','canonical@example.test'] loop
    rejected:=false;
    begin
      perform public.create_broker_lead(org,project,'Email conflict','+5562999990020',gen_random_uuid(),variant);
    exception when raise_exception then rejected:=true; assert sqlerrm=conflict_message,'Email conflict leaked details';
    end;
    assert rejected,'Foreign email duplicate was accepted';
  end loop;
  rejected:=false;
  begin
    perform public.create_broker_lead(org,project,'Mixed identity','+5562999990011',gen_random_uuid(),'foreign@example.test');
  exception when raise_exception then rejected:=true; assert sqlerrm=conflict_message,'Mixed identity leaked details';
  end;
  assert rejected,'Mixed own/foreign identities were accepted';
  foreach variant in array array[request_id::text,'60000000-0000-4000-8000-000000000001'] loop
    rejected:=false;
    begin
      perform public.create_broker_lead(org,project,'Changed retry payload','+5562999990001',variant::uuid);
    exception when raise_exception then rejected:=true; assert sqlerrm=conflict_message,'Request collision leaked details';
    end;
    assert rejected,'Request collision was accepted';
  end loop;
  result:=public.create_broker_lead(org,project,'Scoped identity','+5562999990099',gen_random_uuid());
  assert result->'created'='true'::jsonb,'Identity from another organization leaked or blocked this scope';
  reset role;
  assert (select person_name from public.crm_records where id='60000000-0000-4000-8000-000000000002')='Owned lead','Duplicate overwrote existing customer data';
  assert (select broker_user_id from public.crm_records where id='60000000-0000-4000-8000-000000000001')='20000000-0000-4000-8000-000000000002'::uuid,'Foreign lead was appropriated';

  -- Authentication and tenant/project boundaries fail closed.
  foreach actor in array array[null::uuid,'20000000-0000-4000-8000-000000000003'::uuid,'20000000-0000-4000-8000-000000000004'::uuid,'20000000-0000-4000-8000-000000000005'::uuid] loop
    perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
    set local role authenticated;
    rejected:=false;
    begin
      perform public.create_broker_lead(org,project,'Unauthorized actor','+5562999990030',gen_random_uuid());
    exception when insufficient_privilege then rejected:=true;
    end;
    assert rejected,'Anonymous, inactive, non-broker or foreign-tenant actor was accepted';
    reset role;
  end loop;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',broker,'role','authenticated')::text,true);
  set local role authenticated;
  foreach variant in array array['30000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000003'] loop
    rejected:=false;
    begin
      perform public.create_broker_lead(org,variant::uuid,'Unavailable project','+5562999990031',gen_random_uuid());
    exception when insufficient_privilege then rejected:=true;
    end;
    assert rejected,'Foreign or inactive project was accepted';
  end loop;
  foreach phone in array array['12345','invalid 62999990001','+00000000',repeat('9',51)] loop
    rejected:=false;
    begin
      perform public.create_broker_lead(org,project,'Invalid phone',phone,gen_random_uuid());
    exception when raise_exception then rejected:=true;
    end;
    assert rejected,'Invalid phone was accepted';
  end loop;
  rejected:=false;
  begin
    perform public.create_broker_lead(org,project,'Invalid email','+5562999990032',gen_random_uuid(),'bad@address');
  exception when raise_exception then rejected:=true;
  end;
  assert rejected,'Invalid email was accepted';
  reset role;

  -- Other ingress still reaches the native queue; dispatch is a local stub only.
  insert into public.crm_records(organization_id,project_id,person_name,phone,source,source_channel)
  values(org,project,'Synthetic existing ingress','+5562999990040','Manual','manual');
  assert (select count(*) from public.crm_ai_jobs)=1,'Other ingress queue behavior changed';
  assert (select count(*) from private.test_dispatch_calls)=1,'Other ingress dispatch behavior changed';
end $test$;

rollback;
