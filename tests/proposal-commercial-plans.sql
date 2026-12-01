-- Pure arithmetic/date regressions. The policy is a local composite value only.
do $test$
declare
  p public.crm_negotiation_parameters; terms jsonb; result jsonb; rows jsonb; variant jsonb;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
  first_due date; first_balloon date; construction_first date; saldo_first date;
  method text; first_amount numeric; last_amount numeric; expected numeric;
begin
  p.max_installments:=180; p.min_down_payment_pct:=0; p.monthly_interest_rate:=0.006;
  p.max_down_payment_installments:=6; p.allow_down_payment_installments:=true;
  p.down_payment_interest_rate:=0.0033; p.down_payment_frequency_days:=30;
  p.balloon_limit_pct:=0.4; p.balloon_frequency_months:=12; p.grace_months:=0;
  p.parameters:='{"interest_rate_tiers":[{"max_installments":96,"monthly_interest_rate":0.0033},{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.006}],"annual_balloon_max_count":8,"down_payment_options":[{"installments":3,"monthly_interest_rate":0},{"installments":6,"monthly_interest_rate":0.0033}],"proposal_plans":{"flex":{"enabled":true},"safra":{"enabled":true},"investidor":{"enabled":true,"down_payment_pct":0.1,"max_down_payment_installments":6,"construction_pct":0.2,"max_construction_installments":24,"allowed_terms":[120,180],"interest_rate_tiers":[{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.0075}],"construction_balloon_count":4,"construction_balloon_amount":9600,"construction_balloon_frequency_months":6}}}'::jsonb;
  first_due:=((due+interval '2 months')::date+interval '1 month')::date;
  terms:=jsonb_build_object('sale_price',400000,'down_payment',40000,'down_count',3,
    'months',180,'monthly_rate',0.006,'amortization_method','price','balloon_total',160000,
    'balloon_count',8,'first_due',first_due,'down_due',due);
  foreach method in array array['price','sacoc'] loop
    result:=private.build_commercial_proposal_plan(p,terms||jsonb_build_object('amortization_method',method));
    rows:=result->'payment_plan';
    assert result->>'commercial_plan'='flex','Legacy default must remain Flex';
    assert jsonb_array_length(rows)=191,'Flex row count changed';
    assert not exists(select 1 from jsonb_array_elements(rows) row where row?'phase'),'Legacy Flex shape changed';
    assert (rows->0->>'amount')::numeric=13333.33 and (rows->1->>'amount')::numeric=13333.34,'Entry cent allocation changed';
    select (row->>'amount')::numeric into first_amount from jsonb_array_elements(rows) row where row->>'installment_type'='mensal' order by (row->>'installment_number')::integer limit 1;
    select (row->>'amount')::numeric into last_amount from jsonb_array_elements(rows) row where row->>'installment_type'='mensal' order by (row->>'installment_number')::integer desc limit 1;
    expected:=case when method='price' then round(200000*0.006/(1-power(1.006,-180)),2) else round(200000.0/180*1.006,2) end;
    assert first_amount=expected,'Flex first monthly changed';
    assert method<>'price' or first_amount=last_amount,'Price must stay constant';
    assert exists(select 1 from jsonb_array_elements(rows) row where row->>'installment_type'='balao' and (row->>'due_date')::date=(first_due+interval '11 months')::date),'Flex annual balloon date changed';
  end loop;

  -- Safra now consists of cash entry plus up to four interest-free annual payments.
  first_balloon:=(due+interval '12 months')::date;
  terms:=terms||jsonb_build_object('commercial_plan','safra','down_count',1,'months',0,'monthly_rate',0,
    'balloon_total',360000,'balloon_count',4,'first_balloon_due',first_balloon);
  result:=private.build_commercial_proposal_plan(p,terms); rows:=result->'payment_plan';
  assert result->'plan_terms'->'first_due'='null'::jsonb,'Safra retained a monthly schedule';
  assert jsonb_array_length(rows)=5,'Safra must contain one entry plus four balloons';
  assert not exists(select 1 from jsonb_array_elements(rows) row where row->>'installment_type'='mensal'),'Safra contains monthly installments';
  assert (select min((row->>'due_date')::date) from jsonb_array_elements(rows) row where row->>'installment_type'='balao')=first_balloon,'Safra first season mismatch';
  assert (select max((row->>'due_date')::date) from jsonb_array_elements(rows) row where row->>'installment_type'='balao')=(first_balloon+interval '36 months')::date,'Safra annual calendar mismatch';
  assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(rows) row)=400000,'Safra added interest or lost principal';
  for variant in select value from jsonb_array_elements(jsonb_build_array(
    jsonb_build_object('first_balloon_due',due),jsonb_build_object('balloon_count',5),
    jsonb_build_object('balloon_total',160000),jsonb_build_object('monthly_rate',0.0033),
    jsonb_build_object('down_count',2),jsonb_build_object('months',1))) loop
    begin
      perform private.build_commercial_proposal_plan(p,terms||variant);
      raise exception 'Invalid Safra terms accepted: %',variant using errcode='XX000';
    exception when raise_exception then null;
    end;
  end loop;

  construction_first:=due;
  saldo_first:=((construction_first+interval '23 months')::date+interval '1 month')::date;
  terms:=jsonb_build_object('commercial_plan','investidor','sale_price',396000,'down_payment',39600,
    'down_count',6,'months',120,'monthly_rate',0.005,'amortization_method','price',
    'balloon_total',38400,'balloon_count',4,'first_due',saldo_first,'down_due',due,
    'construction_count',24,'construction_first_due',construction_first,
    'construction_total',1); -- A forged amount must be ignored and derived from the policy.
  result:=private.build_commercial_proposal_plan(p,terms); rows:=result->'payment_plan';
  assert (result->>'construction_total')::numeric=79200,'Construction amount must be derived from 20%';
  assert (result->>'principal')::numeric=277200,'Construction balloons changed the final 70% principal';
  assert jsonb_array_length(rows)=154,'Investor row count mismatch';
  assert rows->0->>'installment_type'='entrada' and (rows->0->>'amount')::numeric=6600,'Investor entry must be interest-free';
  assert rows->6->>'installment_type'='reforco' and rows->6->>'phase'='obras' and (rows->6->>'amount')::numeric=1700,'Construction monthly mismatch';
  assert rows->30->>'installment_type'='mensal' and rows->30->>'phase'='saldo','Final monthly numbering/phase mismatch';
  assert (rows->30->>'amount')::numeric=round(277200*0.005/(1-power(1.005,-120)),2),'Investor Price rate/principal mismatch';
  assert rows->150->>'installment_type'='balao' and (rows->150->>'due_date')::date=(construction_first+interval '5 months')::date,'First work balloon must be month 6';
  assert (rows->153->>'due_date')::date=(construction_first+interval '23 months')::date,'Last work balloon must be month 24';
  assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(rows) row where row->>'phase'='obras')=79200,'20% works phase must include balloons';
  result:=private.build_commercial_proposal_plan(p,terms||'{"balloon_total":0,"balloon_count":0,"months":180,"monthly_rate":0.0075}'::jsonb);
  assert (result->'payment_plan'->6->>'amount')::numeric=3300,'Without balloons, works must remain 20% / 24';
  assert (result->>'monthly_rate')::numeric=0.0075,'180-month investor rate mismatch';
  for variant in select value from jsonb_array_elements(jsonb_build_array(
    '{"months":240}', '{"months":121}', '{"monthly_rate":0.006}', '{"down_payment":0}',
    '{"down_payment":39601}', '{"down_count":7}', '{"amortization_method":"sacoc"}',
    '{"construction_count":23}', '{"balloon_count":3}', '{"balloon_total":38399}',
    jsonb_build_object('construction_first_due',due-1),jsonb_build_object('first_due',saldo_first-1))) loop
    if jsonb_typeof(variant)='string' then variant:=(variant#>>'{}')::jsonb; end if;
    begin
      perform private.build_commercial_proposal_plan(p,terms||variant);
      raise exception 'Invalid Investor terms accepted: %',variant using errcode='XX000';
    exception when raise_exception then null;
    end;
  end loop;
  p.parameters:=jsonb_set(p.parameters,'{proposal_plans,investidor,enabled}','false'::jsonb);
  begin
    perform private.build_commercial_proposal_plan(p,terms);
    raise exception 'Disabled plan accepted' using errcode='XX000';
  exception when raise_exception then null;
  end;
end $test$;

-- Integration: uses an existing scoped broker/lead and available lot, but every
-- proposal, reservation, installment and audit written by the test is rolled back.
do $integration$
declare
  policy public.crm_negotiation_parameters; unit_row public.crm_inventory_units;
  saved public.crm_proposals; broker uuid; administrator uuid; org uuid; lead_id uuid; other_lead uuid;
  request_id uuid; terms jsonb; result jsonb; document jsonb; code text;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
  before_proposals bigint; before_reservations bigint;
begin
  select p.* into policy from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id
  where p.active and p.is_default and project.name='Residencial Solaris Home & Resort'
    and p.parameters->'proposal_plans'->'investidor'->'enabled'='true'::jsonb
  order by p.created_at desc limit 1;
  assert policy.id is not null,'Missing enabled Solaris policy';
  org:=policy.organization_id;
  select user_id into administrator from public.organization_members
  where organization_id=org and active and role='admin' order by created_at limit 1;
  select member.user_id,lead.id into broker,lead_id from public.organization_members member
  join public.crm_records lead on lead.organization_id=member.organization_id and lead.broker_user_id=member.user_id
  left join public.crm_campaigns campaign on campaign.id=lead.campaign_id
  where member.organization_id=org and member.active and member.role='corretor'
    and lead.project_id=policy.project_id and lead.record_status='aberta'
    and (campaign.negotiation_policy_id is null or campaign.negotiation_policy_id=policy.id)
  order by lead.id limit 1;
  select unit.* into unit_row from public.crm_inventory_units unit
  where unit.organization_id=org and unit.project_id=policy.project_id and unit.active and unit.status='disponivel'
    and not exists(select 1 from public.crm_unit_reservations reservation where reservation.unit_id=unit.id and reservation.status='ativa')
    and not exists(select 1 from public.crm_contracts contract where contract.unit_id=unit.id and contract.status<>'cancelado')
  order by unit.id limit 1;
  assert broker is not null and administrator is not null and lead_id is not null and unit_row.id is not null,'Missing scoped integration fixtures';
  select count(*) into before_proposals from public.crm_proposals;
  select count(*) into before_reservations from public.crm_unit_reservations;
  foreach code in array array['flex','safra','investidor'] loop
    begin
      perform set_config('request.jwt.claims',jsonb_build_object('sub',broker,'role','authenticated')::text,true);
      request_id:=gen_random_uuid();
      terms:=jsonb_build_object('commercial_plan',code,'policy_id',policy.id,'sale_price',396000,'down_payment',39600,
        'down_count',6,'months',120,'monthly_rate',0.005,'amortization_method','price','balloon_total',0,'balloon_count',0,
        'down_due',due,'first_due',((due+interval '5 months')::date+interval '1 month')::date,
        'conditions','ROLLBACK ONLY: commercial modality regression');
      if code='safra' then
        terms:=terms||jsonb_build_object('down_count',1,'months',0,'monthly_rate',0,'balloon_total',356400,'balloon_count',4,'first_balloon_due',(due+interval '12 months')::date);
      elsif code='investidor' then
        terms:=terms||jsonb_build_object('balloon_total',38400,'balloon_count',4,'construction_count',24,
          'construction_first_due',due,'first_due',((due+interval '23 months')::date+interval '1 month')::date);
      end if;
      select lead.id into other_lead from public.crm_records lead where lead.organization_id=org
        and lead.record_status='aberta' and not private.broker_can_read_record(org,lead.id) limit 1;
      set local role authenticated;
      result:=public.get_broker_commercial_context(org);
      assert exists(select 1 from jsonb_array_elements(result->'policies') row
        where row->>'id'=policy.id::text and row->'parameters'?'proposal_plans' and not row?'max_discount_pct'),'Context omitted plan config or leaked restricted terms';
      if other_lead is not null then
        begin
          perform public.submit_broker_proposal(other_lead,unit_row.id,terms,gen_random_uuid());
          raise exception 'Foreign lead accepted' using errcode='XX000';
        exception when insufficient_privilege then null;
        end;
      end if;
      result:=public.submit_broker_proposal(lead_id,unit_row.id,terms,request_id);
      assert (result->>'id')::uuid=request_id,'Proposal not created';
      assert (public.submit_broker_proposal(lead_id,unit_row.id,terms,request_id)->>'id')::uuid=request_id,'Idempotency changed';
      document:=public.get_broker_proposal_document(request_id);
      reset role;
      select * into strict saved from public.crm_proposals where id=request_id;
      assert saved.commercial_plan=code and document->>'commercial_plan'=code,'Plan lost in persistence or PDF';
      assert saved.plan_terms=document->'plan_terms' and saved.payment_plan=document->'payment_plan','PDF and saved schedule differ';
      assert saved.policy_snapshot->>'selected_plan'=code,'Selected modality missing from policy snapshot';
      assert saved.negotiation_policy_id=policy.id,'Base policy identity changed';
      if code='safra' then
        assert saved.installments_count=0 and saved.monthly_interest_rate=0 and saved.grace_months=0,'Safra persisted monthly financing';
        assert saved.down_payment_installments_count=1 and jsonb_array_length(saved.payment_plan)=5,'Safra must persist cash entry and up to four balloons';
      end if;
      assert saved.financed_amount=case when code='investidor' then 277200 else 356400 end,'Persisted financed amount double-counted construction';
      assert saved.approval_status='pendente' and saved.requires_approval,'Broker bypassed approval';
      assert exists(select 1 from public.crm_unit_reservations r where r.proposal_id=request_id and r.status='ativa'),'Reservation missing';
      assert (select count(*) from public.crm_proposal_installments i where i.proposal_id=request_id)=jsonb_array_length(saved.payment_plan),'Stored installments differ from schedule';
      begin
        update public.crm_proposals set commercial_plan=case code when 'flex' then 'safra' else 'flex' end where id=request_id;
        raise exception 'Submitted modality was mutable' using errcode='XX000';
      exception when raise_exception then null;
      end;
      begin
        update public.crm_proposals set plan_terms=plan_terms||'{"construction_total":1}'::jsonb where id=request_id;
        raise exception 'Submitted phase terms were mutable' using errcode='XX000';
      exception when raise_exception then null;
      end;
      begin
        update public.crm_proposals set financed_amount=1 where id=request_id;
        raise exception 'Submitted financed amount was mutable' using errcode='XX000';
      exception when raise_exception then null;
      end;
      begin
        update public.crm_proposals set amortization_method='sacoc' where id=request_id;
        raise exception 'Submitted amortization was mutable' using errcode='XX000';
      exception when raise_exception then null;
      end;
      raise exception 'Successful regression; roll back fixtures' using errcode='ZP012';
    exception when sqlstate 'ZP012' then null;
    end;
    assert not exists(select 1 from public.crm_proposals where id=request_id),'Test proposal remains';
    assert not exists(select 1 from public.crm_unit_reservations where proposal_id=request_id),'Test reservation remains';
  end loop;
  -- Safra with no entry normalizes a stale requested entry count on both write paths.
  foreach code in array array['broker','admin'] loop
    begin
      perform set_config('request.jwt.claims',jsonb_build_object('sub',case when code='broker' then broker else administrator end,'role','authenticated')::text,true);
      request_id:=gen_random_uuid();
      terms:=jsonb_build_object('commercial_plan','safra','policy_id',policy.id,'sale_price',396000,
        'down_payment',0,'down_count',6,'months',0,'monthly_rate',0,'amortization_method','price',
        'balloon_total',396000,'balloon_count',4,'down_due',due,
        'first_balloon_due',(due+interval '1 month')::date,'conditions','ROLLBACK ONLY: zero entry');
      set local role authenticated;
      if code='broker' then
        perform public.submit_broker_proposal(lead_id,unit_row.id,terms,request_id);
        select * into strict saved from public.crm_proposals where id=request_id;
      else
        insert into public.crm_proposals(id,organization_id,project_id,unit_id,crm_record_id,customer_name,status,
          list_price,sale_price,down_payment,down_payment_installments_count,down_payment_first_due_date,
          installments_count,monthly_interest_rate,indexer,grace_months,balloon_total,payment_plan,
          conditions_text,negotiation_policy_id,created_by,amortization_method,commercial_plan,plan_terms)
        values(request_id,org,policy.project_id,unit_row.id,lead_id,'ROLLBACK ONLY: zero entry','submetida',
          unit_row.list_price,396000,0,6,due,0,0,'IPCA',0,396000,'[]'::jsonb,
          'ROLLBACK ONLY',policy.id,administrator,'price','safra',terms)
        returning * into saved;
      end if;
      reset role;
      assert saved.down_payment_installments_count=1 and (saved.plan_terms->>'down_count')::integer=1,'Safra zero-entry count was not normalized in persistence';
      assert saved.installments_count=0 and saved.monthly_interest_rate=0 and saved.grace_months=0,'Safra zero-entry financing fields changed';
      assert saved.balloon_total=396000 and saved.financed_amount=396000 and jsonb_array_length(saved.payment_plan)=4,'Safra zero-entry balance was not preserved';
      assert (saved.payment_plan->0->>'due_date')::date=(due+interval '1 month')::date,'Safra zero entry deferred the annual schedule';
      assert saved.policy_snapshot->'selected_plan_configuration'->>'entry_payment'='cash','Safra snapshot does not describe cash entry';
      raise exception 'Successful zero-entry regression; roll back fixtures' using errcode='ZP014';
    exception when sqlstate 'ZP014' then null;
    end;
  end loop;
  -- The administrative path uses the same server calculation and discards a
  -- forged client schedule/construction amount before storing the proposal.
  begin
    perform set_config('request.jwt.claims',jsonb_build_object('sub',administrator,'role','authenticated')::text,true);
    request_id:=gen_random_uuid();
    set local role authenticated;
    insert into public.crm_proposals(id,organization_id,project_id,unit_id,crm_record_id,customer_name,status,
      list_price,sale_price,down_payment,down_payment_installments_count,down_payment_first_due_date,
      installments_count,monthly_interest_rate,indexer,grace_months,balloon_total,payment_plan,
      conditions_text,negotiation_policy_id,created_by,amortization_method,commercial_plan,plan_terms)
    values(request_id,org,policy.project_id,unit_row.id,lead_id,'ROLLBACK ONLY: administrative modality test','submetida',
      unit_row.list_price,396000,39600,6,due,120,0.005,'IPCA',0,38400,
      '[{"installment_number":1,"installment_type":"mensal","due_date":"2099-01-01","amount":1}]'::jsonb,
      'ROLLBACK ONLY',policy.id,administrator,'price','investidor',
      jsonb_build_object('first_due',((due+interval '23 months')::date+interval '1 month')::date,
        'construction_count',24,'construction_first_due',due,'construction_total',1,'balloon_count',4))
    returning * into saved;
    reset role;
    assert saved.commercial_plan='investidor' and (saved.plan_terms->>'construction_total')::numeric=79200,'Admin construction total trusted client data';
    assert saved.financed_amount=277200,'Admin financed amount must exclude the construction phase';
    assert jsonb_array_length(saved.payment_plan)=154 and (saved.payment_plan->6->>'amount')::numeric=1700,'Admin schedule was not recalculated';
    assert (saved.payment_plan->30->>'amount')::numeric=round(277200*0.005/(1-power(1.005,-120)),2),'Admin final principal mismatch';
    assert saved.policy_snapshot->>'selected_plan'='investidor' and saved.negotiation_policy_id=policy.id,'Admin policy snapshot lost plan/base identity';
    raise exception 'Successful administrative regression; roll back fixtures' using errcode='ZP013';
  exception when sqlstate 'ZP013' then null;
  end;
  assert (select count(*) from public.crm_proposals)=before_proposals,'Test proposals did not roll back';
  assert (select count(*) from public.crm_unit_reservations)=before_reservations,'Test reservations did not roll back';
end $integration$;
