-- Pure regression: local policy value only; no customer, proposal or reservation writes.
do $test$
declare
  policy public.crm_negotiation_parameters; terms jsonb; result jsonb;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
  code text; method text; first_price numeric; first_sacoc numeric;
begin
  policy.max_installments:=180; policy.min_down_payment_pct:=0; policy.monthly_interest_rate:=0.006;
  policy.max_down_payment_installments:=6; policy.allow_down_payment_installments:=true;
  policy.down_payment_interest_rate:=0.0033; policy.down_payment_frequency_days:=30;
  policy.balloon_limit_pct:=0.4; policy.balloon_frequency_months:=12; policy.grace_months:=0;
  policy.parameters:='{"interest_rate_tiers":[{"max_installments":96,"monthly_interest_rate":0.0033},{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.006}],"annual_balloon_max_count":8,"proposal_plans":{"flex":{"enabled":true},"safra":{"enabled":true},"investidor":{"enabled":true,"down_payment_pct":0.1,"max_down_payment_installments":6,"construction_pct":0.2,"max_construction_installments":24,"allowed_terms":[120,180],"interest_rate_tiers":[{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.0075}],"construction_balloon_count":4,"construction_balloon_amount":9600,"construction_balloon_frequency_months":6}}}'::jsonb;

  foreach code in array array['flex','safra','investidor'] loop
    terms:=jsonb_build_object('commercial_plan',code,'sale_price',400000,'down_payment',40000,
      'down_count',1,'months',120,'monthly_rate',0.005,'balloon_total',0,'balloon_count',0,
      'down_due',due,'first_due',(due+interval '1 month')::date,'amortization_method','price');
    if code='safra' then
      terms:=terms||jsonb_build_object('months',0,'monthly_rate',0,'balloon_total',360000,
        'balloon_count',4,'first_balloon_due',(due+interval '12 months')::date);
    elsif code='investidor' then
      terms:=terms||jsonb_build_object('construction_count',24,'construction_first_due',due,
        'first_due',((due+interval '23 months')::date+interval '1 month')::date);
    end if;
    result:=private.build_commercial_proposal_plan(policy,terms);
    assert result->>'commercial_plan'=code,'Price must remain available in every modality';
    if code='safra' then
      assert (result->>'monthly_rate')::numeric=0 and (result->>'down_rate')::numeric=0,'Safra must remain interest-free';
      assert jsonb_array_length(result->'payment_plan')=5 and not exists(select 1 from jsonb_array_elements(result->'payment_plan') row where row->>'installment_type'='mensal'),'Safra must not contain monthly payments';
    else
      assert (result->>'monthly_rate')::numeric=0.005,'Price rate changed';
      select (row->>'amount')::numeric into first_price from jsonb_array_elements(result->'payment_plan') row
        where row->>'installment_type'='mensal' order by (row->>'installment_number')::integer limit 1;
      assert first_price=round((case when code='investidor' then 280000 else 360000 end)*0.005/(1-power(1.005,-120)),2),'Price calculation changed';
    end if;

    if code='flex' then
      result:=private.build_commercial_proposal_plan(policy,terms||'{"amortization_method":"sacoc"}'::jsonb);
      select (row->>'amount')::numeric into first_sacoc from jsonb_array_elements(result->'payment_plan') row
        where row->>'installment_type'='mensal' order by (row->>'installment_number')::integer limit 1;
      assert first_sacoc=3015 and first_sacoc<>first_price,'Flex must retain its existing SACOC calculation';
      result:=private.build_commercial_proposal_plan(policy,(terms-'commercial_plan')||'{"amortization_method":"sacoc"}'::jsonb);
      assert result->>'commercial_plan'='flex','Legacy modality default must remain compatible with SACOC';
    else
      begin
        perform private.build_commercial_proposal_plan(policy,terms||'{"amortization_method":"sacoc"}'::jsonb);
        raise exception 'SACOC incorrectly accepted for %',code using errcode='XX000';
      exception when raise_exception then
        assert sqlerrm='Sistema de amortização inválido para esta modalidade.','Unexpected validation failure';
      end;
    end if;
  end loop;
end $test$;
