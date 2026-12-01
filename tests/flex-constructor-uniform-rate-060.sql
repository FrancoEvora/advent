-- Read-only verification of the live Solaris policy; no customer record writes.
do $test$
declare
  policy public.crm_negotiation_parameters;
  effective public.crm_negotiation_parameters;
  terms jsonb; result jsonb; selected_row jsonb; method text; term integer; balloon_index integer;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
  expected_payment numeric; previous_payment numeric:=1000000;
begin
  select p.* into strict policy
  from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active;
  assert policy.monthly_interest_rate=0.006,'Default financing rate mismatch';
  for term in 1..240 loop
    assert private.commercial_monthly_rate(policy,term)=0.006,'Flex term rate mismatch';
  end loop;
  foreach term in array array[96,120,180,240] loop
    terms:=jsonb_build_object('commercial_plan','flex','sale_price',100000,'down_payment',0,'down_count',1,
      'months',term,'monthly_rate',0.006,'down_due',due,'first_due',(due+interval '1 month')::date,
      'balloon_total',0,'balloon_count',0,'amortization_method','price',
      'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','flex','base_amount',100000));
    result:=private.build_commercial_proposal_plan(policy,terms);
    expected_payment:=round(100000*0.006/(1-power(1.006::numeric,-term)),2);
    assert jsonb_array_length(result->'payment_plan')=term,'Flex schedule length mismatch';
    assert (result->'payment_plan'->0->>'amount')::numeric=expected_payment,'Flex Price payment mismatch';
    assert expected_payment<previous_payment,'Longer term must reduce the Price installment';
    previous_payment:=expected_payment;
    foreach method in array array['price','sacoc'] loop
      result:=private.build_commercial_proposal_plan(policy,terms||jsonb_build_object(
        'amortization_method',method,'balloon_total',20000,'balloon_count',2));
      assert (result->>'principal')::numeric=80000 and (result->>'monthly_rate')::numeric=0.006,'Flex principal or rate mismatch';
      balloon_index:=0;
      for selected_row in select value from jsonb_array_elements(result->'payment_plan')
        where value->>'installment_type'='balao' order by (value->>'due_date')::date loop
        balloon_index:=balloon_index+1;
        assert (selected_row->>'principal_amount')::numeric=10000,'Balloon principal mismatch';
        assert (selected_row->>'amount')::numeric=round(10000*power(1.006::numeric,
          12*balloon_index),2),'Balloon capitalization mismatch';
      end loop;
    end loop;
    begin
      perform private.build_commercial_proposal_plan(policy,terms||'{"monthly_rate":0.0067}'::jsonb);
      raise exception 'Stale Flex rate accepted' using errcode='XX000';
    exception when raise_exception then
      if sqlerrm not like 'A taxa mudou%' then raise; end if;
    end;
  end loop;
  effective:=private.proposal_effective_policy(policy,'investidor');
  foreach term in array array[120,180,240] loop
    assert private.commercial_monthly_rate(effective,term)=0.006,'Constructor term rate mismatch';
    terms:=jsonb_build_object('commercial_plan','investidor','sale_price',400000,'down_payment',40000,
      'down_count',6,'down_due',due,'months',term,'monthly_rate',0.006,'amortization_method','price',
      'construction_count',24,'construction_first_due',due,'balloon_total',0,'balloon_count',0,
      'first_due',(due+interval '24 months')::date,
      'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','investidor','base_amount',400000));
    result:=private.build_commercial_proposal_plan(policy,terms);
    assert (result->>'principal')::numeric=280000 and (result->>'monthly_rate')::numeric=0.006,'Constructor principal or rate mismatch';
    assert (select sum((row->>'amount')::numeric) from jsonb_array_elements(result->'payment_plan') row
      where row->>'phase'='obras')=80000,'Construction tranche changed';
    select value into selected_row from jsonb_array_elements(result->'payment_plan')
      where value->>'installment_type'='mensal' order by (value->>'due_date')::date limit 1;
    assert selected_row is not null and (selected_row->>'amount')::numeric=round(280000*0.006/(1-power(1.006::numeric,-term)),2),'Constructor Price payment mismatch';
    begin
      perform private.build_commercial_proposal_plan(policy,terms||'{"monthly_rate":0.0085}'::jsonb);
      raise exception 'Stale Constructor rate accepted' using errcode='XX000';
    exception when raise_exception then
      if sqlerrm not like 'A taxa mudou%' then raise; end if;
    end;
  end loop;
end $test$;
