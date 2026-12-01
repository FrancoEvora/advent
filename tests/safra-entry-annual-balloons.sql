-- Pure arithmetic and configuration regression. No customer or proposal writes.
do $test$
declare
  policy public.crm_negotiation_parameters; effective public.crm_negotiation_parameters;
  terms jsonb; result jsonb; rows jsonb; variant jsonb; count_value integer;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
  first_balloon date; minimum_balloon date;
begin
  policy.max_installments:=180; policy.min_down_payment_pct:=0; policy.monthly_interest_rate:=0.006;
  policy.max_down_payment_installments:=6; policy.allow_down_payment_installments:=true;
  policy.down_payment_interest_rate:=0.0033; policy.down_payment_frequency_days:=30;
  policy.balloon_limit_pct:=0.4; policy.balloon_frequency_months:=12; policy.grace_months:=2;
  policy.indexer:='IPCA';
  policy.parameters:='{"interest_rate_tiers":[{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.006}],"annual_balloon_max_count":8,"down_payment_options":[{"installments":6,"monthly_interest_rate":0.0033}],"proposal_plans":{"flex":{"enabled":true},"safra":{"enabled":true}}}'::jsonb;
  effective:=private.proposal_effective_policy(policy,'safra');
  assert effective.max_installments=0 and effective.monthly_interest_rate=0 and effective.grace_months=0,'Safra inherited monthly financing';
  assert effective.max_down_payment_installments=1 and not effective.allow_down_payment_installments
    and effective.down_payment_interest_rate=0,'Safra entry must be cash without interest';
  assert effective.balloon_limit_pct=1 and effective.balloon_frequency_months=12
    and (effective.parameters->>'annual_balloon_max_count')::integer=4,'Safra limits must allow its entire balance in up to four annual payments';
  assert effective.indexer='IPCA','The existing indexer must be preserved';
  minimum_balloon:=(due+interval '1 month')::date;
  first_balloon:=(due+interval '12 months')::date;
  terms:=jsonb_build_object('commercial_plan','safra','sale_price',400000.01,'down_payment',40000,
    'down_count',1,'months',0,'monthly_rate',0,'amortization_method','price','balloon_total',360000.01,
    'balloon_count',4,'down_due',due,'first_balloon_due',first_balloon);
  for count_value in 1..4 loop
    result:=private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('balloon_count',count_value));
    rows:=result->'payment_plan';
    assert jsonb_array_length(rows)=count_value+1,'Safra must have at most one entry plus four balloons';
    assert not exists(select 1 from jsonb_array_elements(rows) row where row->>'installment_type' not in ('entrada','balao')),'Safra contains monthly or construction installments';
    assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(rows) row)=400000.01,'Safra increased price with interest or lost cents';
    assert (rows->0->>'amount')::numeric=40000 and rows->0->>'phase'='entrada','Cash entry mismatch';
    assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(rows) row where row->>'installment_type'='balao')=360000.01,'Full balance must be in annual balloons';
    assert (select max((row->>'due_date')::date) from jsonb_array_elements(rows) row where row->>'installment_type'='balao')=(first_balloon+make_interval(months=>(count_value-1)*12))::date,'Annual calendar mismatch';
    assert (result->>'monthly_rate')::numeric=0 and (result->>'down_rate')::numeric=0
      and (result->>'grace_months')::integer=0 and (result->>'principal')::numeric=0,'Safra must have no monthly principal, interest or grace';
    assert result->'plan_terms'->'first_due'='null'::jsonb,'Safra must not retain a monthly due date';
  end loop;
  -- An explicit seasonal date is allowed from the next month after the entry.
  result:=private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('first_balloon_due',minimum_balloon));
  assert (result->'payment_plan'->1->>'due_date')::date=minimum_balloon,'Earliest season was rejected';

  -- Zero entry cannot defer the first permitted season through fictitious entries.
  result:=private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('down_payment',0,'down_count',6,
    'balloon_total',400000.01,'first_balloon_due',minimum_balloon));
  assert jsonb_array_length(result->'payment_plan')=4 and (result->>'down_count')::integer=1
    and (result->'plan_terms'->>'down_count')::integer=1,'Zero-entry count was not normalized';
  assert (result->'payment_plan'->0->>'due_date')::date=minimum_balloon,'Zero entry improperly postponed the season';
  assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(result->'payment_plan') row)=400000.01,'Zero-entry sum mismatch';

  -- A fully paid entry has no remaining balloons and still produces one payment.
  result:=private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('down_payment',400000.01,
    'balloon_total',0,'balloon_count',0,'first_balloon_due',null));
  assert jsonb_array_length(result->'payment_plan')=1 and (result->>'balloon_total')::numeric=0,'Full entry should not generate zero-value balloons';

  for variant in select value from jsonb_array_elements(jsonb_build_array(
    '{"months":1}'::jsonb,'{"monthly_rate":0.005}'::jsonb,'{"amortization_method":"sacoc"}'::jsonb,
    '{"down_count":2}'::jsonb,'{"balloon_count":5}'::jsonb,'{"balloon_count":0}'::jsonb,
    '{"balloon_total":160000}'::jsonb,'{"balloon_total":360000.02}'::jsonb,
    jsonb_build_object('first_balloon_due',minimum_balloon-1),'{"first_balloon_due":null}'::jsonb)) loop
    begin
      perform private.build_commercial_proposal_plan(policy,terms||variant);
      raise exception 'Invalid Safra terms accepted: %',variant using errcode='XX000';
    exception when raise_exception then null;
    end;
  end loop;
  policy.min_down_payment_pct:=0.1;
  begin
    perform private.build_commercial_proposal_plan(policy,terms||'{"down_payment":0,"balloon_total":400000.01}'::jsonb);
    raise exception 'Safra ignored the base minimum entry' using errcode='XX000';
  exception when raise_exception then null;
  end;
end $test$;
