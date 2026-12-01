-- LOCAL ONLY: synthetic broker/admin fixtures in the isolated PostgreSQL harness.
-- Do not run this integration suite against a hosted project or real customers.
do $guard$ begin
  if current_setting('app.commercial_pricing_v2_test',true) is distinct from 'isolated' then
    raise exception 'This test requires isolated commercial pricing fixtures.';
  end if;
end $guard$;

do $test$
declare
  policy public.crm_negotiation_parameters; unit_row public.crm_inventory_units; saved public.crm_proposals;
  org uuid; broker uuid; administrator uuid; lead_id uuid; foreign_lead uuid; request_id uuid;
  path text; code text; base_amount numeric; down_amount numeric; net_amount numeric;
  terms jsonb; quote jsonb; response jsonb; document jsonb; variant jsonb;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
  before_proposals bigint; before_reservations bigint;
begin
  select * into strict policy from public.crm_negotiation_parameters where name='Política comercial Solaris — 2026.11' and active;
  org:=policy.organization_id;
  select user_id into broker from public.organization_members where organization_id=org and role='corretor' and active limit 1;
  select user_id into administrator from public.organization_members where organization_id=org and role='admin' and active limit 1;
  select id into lead_id from public.crm_records where organization_id=org and broker_user_id=broker and record_status='aberta' limit 1;
  select id into foreign_lead from public.crm_records where organization_id=org and broker_user_id<>broker limit 1;
  select * into strict unit_row from public.crm_inventory_units where unit_code='TEST-ONLY';
  before_proposals:=(select count(*) from public.crm_proposals);
  before_reservations:=(select count(*) from public.crm_unit_reservations);

  foreach path in array array['broker','admin'] loop
    foreach code in array array['a_vista','safra','flex','investidor'] loop
      begin
        request_id:=gen_random_uuid();
        base_amount:=case when path='broker' and code='flex' then unit_row.list_price else 380000 end;
        terms:=jsonb_build_object('commercial_plan',code,'policy_id',policy.id,'down_count',1,
          'months',case when code in ('safra','a_vista') then 0 else 240 end,
          'monthly_rate',case when code in ('safra','a_vista') then 0 else 0.006 end,
          'amortization_method','price','down_due',due,'first_due',(due+interval '1 month')::date,
          'balloon_count',case when code in ('safra','flex') then 2 else 0 end,
          'balloon_total',0,'construction_count',case when code='investidor' then 1 else 0 end,
          'pricing',jsonb_build_object('calculation_version',2,'commercial_plan',code,'base_amount',base_amount,
            'discount_amount',1,'net_amount',1,'discount_rate',0.99,'entry_discount_version',1,'entry_base_pct',0.1));
        if code='flex' and policy.parameters#>>'{proposal_plans,flex,financing_start_rule}'='proposal_plus_30_days' then
          terms:=terms||jsonb_build_object('financing_start_rule','proposal_plus_30_days',
            'schedule_reference_date',(now() at time zone 'America/Sao_Paulo')::date,
            'first_due',(now() at time zone 'America/Sao_Paulo')::date+30);
        end if;
        quote:=private.quote_commercial_proposal_price(policy,terms);
        net_amount:=(quote->>'net_amount')::numeric;
        down_amount:=case when code='a_vista' then net_amount when code in ('flex','investidor') then (quote->>'entry_net_amount')::numeric else round(base_amount*0.1,2) end;
        terms:=terms||jsonb_build_object('sale_price',net_amount,'down_payment',down_amount);
        if code='safra' then
          terms:=terms||jsonb_build_object('balloon_total',net_amount-down_amount,'first_balloon_due',(due+interval '12 months')::date,'first_due',null);
        elsif code='flex' then
          terms:=terms||jsonb_build_object('balloon_total',round(base_amount*0.2,2));
        elsif code='investidor' then
          terms:=terms||jsonb_build_object('down_count',1,'construction_first_due',due,'first_due',((due+interval '5 months')::date+interval '1 month')::date);
        end if;
        if code='investidor' and policy.parameters#>>'{proposal_plans,investidor,construction_start_rule}'='after_entry' then
          terms:=terms||jsonb_build_object('construction_first_due',(due+interval '1 month')::date);
        end if;
        perform set_config('request.jwt.claims',jsonb_build_object('sub',case when path='broker' then broker else administrator end,'role','authenticated')::text,true);
        set local role authenticated;
        if path='broker' then
          if foreign_lead is not null then
            begin
              perform public.submit_broker_proposal(foreign_lead,unit_row.id,terms,gen_random_uuid());
              raise exception 'Foreign lead accepted by pricing v2 RPC' using errcode='XX000';
            exception when insufficient_privilege then null;
            end;
          end if;
          response:=public.get_broker_commercial_context(org);
          assert exists(select 1 from jsonb_array_elements(response->'policies') p where p->>'id'=policy.id::text and p->'parameters'->'proposal_calculation_version'='2'::jsonb),'Broker context omitted pricing version';
          response:=public.submit_broker_proposal(lead_id,unit_row.id,terms,request_id);
          assert (response->>'id')::uuid=request_id,'Broker proposal not created';
          assert (public.submit_broker_proposal(lead_id,unit_row.id,terms,request_id)->>'id')::uuid=request_id,'Broker retry lost idempotence';
          document:=public.get_broker_proposal_document(request_id);
          select * into strict saved from public.crm_proposals where id=request_id;
          assert document->'plan_terms'->'pricing'=quote and document->'payment_plan'=saved.payment_plan,'Broker PDF lost canonical pricing or balloon charges';
          assert saved.approval_status='pendente' and saved.requires_approval,'Broker bypassed commercial approval';
          if code='flex' then
            assert saved.discount_amount=round(base_amount*0.01,2) and (quote->>'entry_discount_amount')::numeric=round(base_amount*0.01,2),'Entry discount not persisted';
            assert saved.approval_status='pendente' and saved.requires_approval,'Full-price Flex broker bypassed the external review guard';
          end if;
          assert (select count(*) from public.crm_proposal_installments where proposal_id=request_id)=jsonb_array_length(saved.payment_plan),'Broker installment persistence diverged';
        else
          insert into public.crm_proposals(id,organization_id,project_id,unit_id,crm_record_id,customer_name,status,
            list_price,sale_price,down_payment,down_payment_installments_count,down_payment_first_due_date,
            installments_count,monthly_interest_rate,indexer,grace_months,balloon_total,payment_plan,
            negotiation_policy_id,created_by,amortization_method,commercial_plan,plan_terms)
          values(request_id,org,policy.project_id,unit_row.id,lead_id,'Synthetic v2 administrative proposal','submetida',
            1,net_amount,down_amount,(terms->>'down_count')::integer,due,(terms->>'months')::integer,
            (terms->>'monthly_rate')::numeric,'FORGED',99,(terms->>'balloon_total')::numeric,
            '[{"installment_number":1,"installment_type":"mensal","due_date":"2099-01-01","amount":1}]'::jsonb,
            policy.id,administrator,'price',code,terms)
          returning * into saved;
          assert saved.list_price=unit_row.list_price,'Client list_price bypassed the approval reference';
          assert saved.requires_approval and saved.approval_status='pendente','Negotiated/automatic discount bypassed administrative approval';
        end if;
        reset role;
        if code='flex' and policy.parameters#>>'{proposal_plans,flex,financing_start_rule}'='proposal_plus_30_days' then
          assert saved.plan_terms->>'financing_start_rule'='proposal_plus_30_days','Schedule rule lost during save';
          assert saved.policy_snapshot->'plan_terms'->>'financing_start_rule'='proposal_plus_30_days','Schedule rule lost in snapshot';
          assert (saved.plan_terms->>'first_due')::date=(now() at time zone 'America/Sao_Paulo')::date+30,'Saved financing postponed';
        end if;
        if code='investidor' and policy.parameters#>>'{proposal_plans,investidor,construction_start_rule}'='after_entry' then
          assert saved.plan_terms->>'construction_start_rule'='after_entry' and saved.policy_snapshot->'plan_terms'->>'construction_start_rule'='after_entry','Sequential stage rule not saved';
          assert not exists(select 1 from jsonb_array_elements(saved.payment_plan) row where row->>'installment_type'<>'entrada' and (row->>'due_date')::date<=due),'Saved stage overlaps entry';
        end if;
        assert saved.sale_price=net_amount and saved.discount_amount=greatest(unit_row.list_price-net_amount,0),'Stored total discount differs from stock price versus net';
        assert saved.plan_terms->'pricing'=quote and saved.policy_snapshot->'pricing'=quote and saved.policy_snapshot->'calculation_version'='2'::jsonb,'Canonical pricing snapshot missing or trusted client fields';
        assert saved.policy_snapshot->>'selected_plan'=code and saved.negotiation_policy_id=policy.id,'Plan/base policy identity changed';
        if code='a_vista' then
          assert saved.indexer is null and saved.installments_count=0 and saved.financed_amount=0 and jsonb_array_length(saved.payment_plan)=1,'Cash persistence has financing or indexation';
        else
          assert saved.indexer='IPCA','Persisted indexer did not follow the policy';
        end if;
        if code='investidor' then
          assert saved.financed_amount=266000 and (saved.plan_terms->>'construction_total')::numeric=68400,'Investor persisted a discounted financing principal or gross works';
        end if;
        if code='flex' then
          assert exists(select 1 from jsonb_array_elements(saved.payment_plan) payment where payment->>'installment_type'='balao' and (payment->>'interest_amount')::numeric>0),'Capitalized balloon charges were lost';
        end if;
        assert exists(select 1 from public.crm_unit_reservations where proposal_id=request_id and status='ativa'),'Reservation was not created';
        begin
          update public.crm_proposals set plan_terms=jsonb_set(plan_terms,'{pricing,base_amount}','1'::jsonb) where id=request_id;
          raise exception 'Submitted pricing was mutable' using errcode='XX000';
        exception when raise_exception then null;
        end;
        raise exception 'Rollback isolated v2 proposal' using errcode='ZV201';
      exception when sqlstate 'ZV201' then null;
      end;
    end loop;
  end loop;
  assert (select count(*) from public.crm_proposals)=before_proposals,'Fixture proposal did not roll back';
  assert (select count(*) from public.crm_unit_reservations)=before_reservations,'Fixture reservation did not roll back';
end $test$;
