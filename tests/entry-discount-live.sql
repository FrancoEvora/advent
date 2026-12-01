-- Read-only synthetic calculations against the active Solaris policy.
-- No customer, proposal, reservation or contract writes.
do $test$
declare
  policy public.crm_negotiation_parameters;
  terms jsonb; quote jsonb; result jsonb; saved_quote jsonb; changed jsonb;
  code text; count integer; works integer;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
  expected_entry_discount numeric;
begin
  select p.* into strict policy from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active;
  foreach code in array array['flex','investidor'] loop
    assert policy.parameters->'proposal_plans'->code->'entry_discount_max_pct'='0.1'::jsonb,'Entry discount not active';
    assert policy.parameters->'proposal_plans'->code->'entry_discount_max_installments'='6'::jsonb,'Entry scale limit changed';
    for count in 1..6 loop
      works:=case when code='investidor' then 1 else 0 end;
      expected_entry_discount:=(array[4000,3200,2400,1600,800,0]::numeric[])[count];
      terms:=jsonb_build_object('commercial_plan',code,'down_count',count,'months',240,'monthly_rate',0.006,
        'down_due',due,'first_due',(due+interval '24 months')::date,'construction_count',works,
        'construction_first_due',due,'balloon_total',0,'balloon_count',0,'amortization_method','price',
        'pricing',jsonb_build_object('calculation_version',2,'commercial_plan',code,'base_amount',400000,
          'entry_discount_version',1,'entry_base_pct',0.1,'entry_discount_amount',39999,'entry_net_amount',1));
      if code='flex' and policy.parameters#>>'{proposal_plans,flex,financing_start_rule}'='proposal_plus_30_days' then
        terms:=terms||jsonb_build_object('financing_start_rule','proposal_plus_30_days',
          'schedule_reference_date',(now() at time zone 'America/Sao_Paulo')::date,
          'first_due',(now() at time zone 'America/Sao_Paulo')::date+30);
      end if;
      if code='investidor' and policy.parameters#>>'{proposal_plans,investidor,construction_start_rule}'='after_entry' then
        terms:=terms||jsonb_build_object('construction_first_due',((due+make_interval(months=>count-1))::date+interval '1 month')::date);
      end if;
      quote:=private.quote_commercial_proposal_price(policy,terms);
      assert (quote->>'entry_discount_amount')::numeric=expected_entry_discount,'Entry discount mismatch or client amount trusted';
      assert (quote->>'entry_net_amount')::numeric=40000-expected_entry_discount,'Entry net mismatch';
      assert (quote->>'discount_amount')::numeric=expected_entry_discount+case when code='investidor' then 8000 else 0 end,'Discounts did not add once';
      terms:=terms||jsonb_build_object('sale_price',(quote->>'net_amount')::numeric,'down_payment',(quote->>'entry_net_amount')::numeric);
      result:=private.build_commercial_proposal_plan(policy,terms);
      assert (result->>'principal')::numeric=case when code='investidor' then 280000 else 360000 end,'Discount increased principal';
      assert (result->>'down_rate')::numeric=0 and (result->>'monthly_rate')::numeric=0.006,'Rate mismatch';
      assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(result->'payment_plan') row
        where row->>'installment_type'='entrada')=40000-expected_entry_discount,'Entry schedule total mismatch';
      saved_quote:=result->'plan_terms'->'pricing';
      assert saved_quote=quote,'Saved quote did not record canonical entry discount';
      begin
        perform private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('down_payment',(quote->>'entry_net_amount')::numeric+1));
        raise exception 'Incorrect net entry accepted' using errcode='XX000';
      exception when raise_exception then
        if sqlerrm not like 'A entrada líquida diverge%' then raise; end if;
      end;
      begin
        perform private.build_commercial_proposal_plan(policy,jsonb_set(terms,'{pricing}',(terms->'pricing')-'entry_discount_version'));
        raise exception 'Stale client accepted' using errcode='XX000';
      exception when raise_exception then
        if sqlerrm not like 'O desconto da entrada mudou%' then raise; end if;
      end;
    end loop;
  end loop;
end $test$;
