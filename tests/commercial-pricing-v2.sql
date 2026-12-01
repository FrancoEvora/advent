-- Pure commercial calculation regression: local composite policy only.
-- No customer, proposal, reservation or contract writes.
do $test$
declare
  policy public.crm_negotiation_parameters; legacy public.crm_negotiation_parameters;
  terms jsonb; result jsonb; quote jsonb; rows jsonb; selected_row jsonb; variant jsonb;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
  count_value integer; term integer; method text; expected_discount numeric; expected_rate numeric;
begin
  policy.max_installments:=240; policy.min_down_payment_pct:=0; policy.monthly_interest_rate:=0.0033;
  policy.max_down_payment_installments:=6; policy.allow_down_payment_installments:=true;
  policy.down_payment_interest_rate:=0.0033; policy.down_payment_frequency_days:=30;
  policy.balloon_limit_pct:=0.4; policy.balloon_frequency_months:=12; policy.grace_months:=0; policy.indexer:='IPCA';
  policy.parameters:='{"proposal_calculation_version":2,"interest_rate_tiers":[{"max_installments":96,"monthly_interest_rate":0.0033},{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.006},{"max_installments":240,"monthly_interest_rate":0.0085}],"annual_balloon_max_count":8,"down_payment_options":[{"installments":3,"monthly_interest_rate":0},{"installments":6,"monthly_interest_rate":0.0033}],"proposal_plans":{"flex":{"enabled":true,"balloon_interest_mode":"compound_monthly"},"a_vista":{"enabled":true,"discount_pct":0.18},"safra":{"enabled":true,"max_discount_pct":0.1,"max_balloon_count":4},"investidor":{"enabled":true,"down_payment_pct":0.1,"max_down_payment_installments":6,"construction_pct":0.2,"max_construction_installments":24,"construction_discount_max_pct":0.1,"allowed_terms":[120,180,240],"interest_rate_tiers":[{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.0075},{"max_installments":240,"monthly_interest_rate":0.0085}],"construction_balloon_count":4,"construction_balloon_amount":9600,"construction_balloon_frequency_months":6}}}'::jsonb;

  terms:=jsonb_build_object('commercial_plan','a_vista','sale_price',328000,'down_payment',328000,'down_count',1,
    'months',0,'monthly_rate',0,'down_due',due,'amortization_method','price','balloon_total',0,'balloon_count',0,
    'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','a_vista','base_amount',400000,
      'discount_rate',0.99,'discount_amount',1,'net_amount',1));
  result:=private.build_commercial_proposal_plan(policy,terms); quote:=result->'plan_terms'->'pricing';
  assert (quote->>'discount_amount')::numeric=72000 and (quote->>'net_amount')::numeric=328000,'Cash discount was not derived exactly once';
  assert (quote->>'discount_rate')::numeric=0.18,'Client supplied cash discount rate was trusted';
  assert jsonb_array_length(result->'payment_plan')=1 and (result->'payment_plan'->0->>'amount')::numeric=328000,'Cash must have one net payment';
  assert result->'effective_policy'->'indexer'='null'::jsonb and (result->>'monthly_rate')::numeric=0,'Cash must have no indexer or interest';
  assert result->'plan_terms'->'first_due'='null'::jsonb,'Cash retained a monthly due date';
  for variant in select value from jsonb_array_elements(jsonb_build_array(
    '{"sale_price":268960,"down_payment":268960}'::jsonb,'{"down_count":2}'::jsonb,
    '{"months":1}'::jsonb,'{"monthly_rate":0.005}'::jsonb,'{"amortization_method":"sacoc"}'::jsonb,
    '{"balloon_count":1,"balloon_total":1}'::jsonb,'{"pricing":null}'::jsonb,
    '{"pricing":{"calculation_version":1,"commercial_plan":"a_vista","base_amount":400000}}'::jsonb)) loop
    begin
      perform private.build_commercial_proposal_plan(policy,terms||variant);
      raise exception 'Invalid cash/downgrade terms accepted: %',variant using errcode='XX000';
    exception when raise_exception then null;
    end;
  end loop;

  for count_value in 1..4 loop
    expected_discount:=(array[40000,26666.67,13333.33,0]::numeric[])[count_value];
    terms:=jsonb_build_object('commercial_plan','safra','sale_price',400000-expected_discount,
      'down_payment',40000,'down_count',1,'months',0,'monthly_rate',0,'amortization_method','price',
      'down_due',due,'first_balloon_due',(due+interval '12 months')::date,
      'balloon_count',count_value,'balloon_total',360000-expected_discount,
      'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','safra','base_amount',400000));
    result:=private.build_commercial_proposal_plan(policy,terms); rows:=result->'payment_plan';
    assert (result->'plan_terms'->'pricing'->>'discount_amount')::numeric=expected_discount,'Safra fractional discount cent mismatch';
    assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(rows) row)=400000-expected_discount,'Safra net total mismatch';
    assert jsonb_array_length(rows)=count_value+1 and not exists(select 1 from jsonb_array_elements(rows) row where row->>'installment_type' not in ('entrada','balao')),'Safra payment structure changed';
    assert (result->>'monthly_rate')::numeric=0 and (result->>'down_rate')::numeric=0,'Safra gained interest';
  end loop;
  quote:=private.quote_commercial_proposal_price(policy,jsonb_build_object('commercial_plan','safra','balloon_count',1,
    'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','safra','base_amount',100.05)));
  assert (quote->>'discount_amount')::numeric=10.01 and (quote->>'net_amount')::numeric=90.04,'Half-cent discount must round once';
  begin
    perform private.build_commercial_proposal_plan(policy,terms||'{"down_payment":400000,"balloon_total":0,"balloon_count":0}'::jsonb);
    raise exception 'Safra accepted full entry without annual balance' using errcode='XX000';
  exception when raise_exception then null;
  end;

  foreach count_value in array array[1,2,12,23,24] loop
    terms:=jsonb_build_object('commercial_plan','investidor','construction_count',count_value,
      'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','investidor','base_amount',396000.03));
    quote:=private.quote_commercial_proposal_price(policy,terms);
    expected_discount:=case count_value when 1 then 7920 when 2 then 7575.65 when 12 then 4132.17 when 23 then 344.35 else 0 end;
    assert (quote->>'construction_base_amount')::numeric=79200.01 and (quote->>'discount_amount')::numeric=expected_discount,'Works discount cent mismatch';
    foreach term in array array[120,180,240] loop
      expected_rate:=case term when 120 then 0.005 when 180 then 0.0075 else 0.0085 end;
      terms:=terms||jsonb_build_object('sale_price',(quote->>'net_amount')::numeric,'down_payment',39600,
        'down_count',6,'down_due',due,'months',term,'monthly_rate',expected_rate,'amortization_method','price',
        'construction_total',1,'construction_first_due',due,'balloon_total',0,'balloon_count',0,
        'first_due',(greatest((due+interval '5 months')::date,(due+make_interval(months=>count_value-1))::date)+interval '1 month')::date);
      result:=private.build_commercial_proposal_plan(policy,terms); rows:=result->'payment_plan';
      assert (result->>'principal')::numeric=277200.02,'Works discount leaked into final principal';
      assert (result->'plan_terms'->>'construction_total')::numeric=79200.01-expected_discount,'Legacy construction_total must store net works';
      assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(rows) row where row->>'phase'='obras')=79200.01-expected_discount,'Works schedule does not equal its net tranche';
      assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(rows) row where row->>'installment_type'='entrada')=39600,'Investor entry base changed';
      assert (result->>'monthly_rate')::numeric=expected_rate,'Investor selected term/rate mismatch';
    end loop;
  end loop;
  result:=private.build_commercial_proposal_plan(policy,terms||'{"balloon_total":38400,"balloon_count":4}'::jsonb);
  assert (result->'plan_terms'->>'construction_total')::numeric=79200.01,'Maximum works term must have no discount';
  assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(result->'payment_plan') row where row->>'phase'='obras')=79200.01,'Works balloons changed tranche total';
  begin
    perform private.build_commercial_proposal_plan(policy,terms||'{"construction_count":23,"balloon_total":38400,"balloon_count":4}'::jsonb);
    raise exception 'Discounted short works accepted maximum-term balloons' using errcode='XX000';
  exception when raise_exception then null;
  end;

  terms:=jsonb_build_object('commercial_plan','flex','sale_price',400000.03,'down_payment',40000,'down_count',1,
    'months',240,'monthly_rate',0.0085,'down_due',due,'first_due',(due+interval '1 month')::date,
    'balloon_total',80000.03,'balloon_count',2,'amortization_method','price',
    'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','flex','base_amount',400000.03));
  foreach method in array array['price','sacoc'] loop
    result:=private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('amortization_method',method));
    select value into selected_row from jsonb_array_elements(result->'payment_plan') where value->>'installment_type'='balao' order by (value->>'installment_number')::integer limit 1;
    assert (selected_row->>'principal_amount')::numeric=40000.02 and (selected_row->>'amount')::numeric=44276.27 and (selected_row->>'interest_amount')::numeric=4276.25,'First capitalized balloon mismatch';
    select value into selected_row from jsonb_array_elements(result->'payment_plan') where value->>'installment_type'='balao' order by (value->>'installment_number')::integer desc limit 1;
    assert (selected_row->>'principal_amount')::numeric=40000.01 and (selected_row->>'amount')::numeric=49009.67 and (selected_row->>'interest_amount')::numeric=9009.66,'Second capitalized balloon mismatch';
    assert (result->>'principal')::numeric=280000,'Balloon interest was subtracted from monthly principal';
  end loop;
  policy.grace_months:=3;
  result:=private.build_commercial_proposal_plan(policy,terms);
  select value into selected_row from jsonb_array_elements(result->'payment_plan') where value->>'installment_type'='balao' order by (value->>'installment_number')::integer limit 1;
  assert (selected_row->>'amount')::numeric=44276.27 and (selected_row->>'due_date')::date=((due+interval '1 month')::date+interval '14 months')::date,'Grace must move the date without increasing balloon interest';
  begin
    perform private.build_commercial_proposal_plan(policy,terms-'pricing');
    raise exception 'Version 2 accepted an unversioned client' using errcode='XX000';
  exception when raise_exception then null;
  end;
  legacy:=policy; legacy.parameters:=policy.parameters-'proposal_calculation_version';
  result:=private.build_commercial_proposal_plan(legacy,terms-'pricing');
  assert result->'payment_plan'=private.build_commercial_proposal_plan_v1(legacy,terms-'pricing')->'payment_plan','Legacy schedule changed';
  assert not exists(select 1 from jsonb_array_elements(result->'payment_plan') row where row ? 'interest_amount'),'Legacy balloons were capitalized';
end $test$;
