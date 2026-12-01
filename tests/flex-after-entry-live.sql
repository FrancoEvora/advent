-- Read-only calculations against the active policy; no customer/proposal writes.
do $test$
declare
  policy public.crm_negotiation_parameters;
  terms jsonb; quote jsonb; result jsonb; count integer; method text;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
  last_entry date; expected_first date; actual_first date;
begin
  select p.* into strict policy from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active;
  assert policy.parameters#>>'{proposal_plans,flex,financing_start_rule}' is null,'Parallel financing still active';
  foreach method in array array['price','sacoc'] loop
    for count in 1..6 loop
      last_entry:=(due+make_interval(months=>count-1))::date;
      expected_first:=(last_entry+interval '1 month')::date;
      terms:=jsonb_build_object('commercial_plan','flex','down_count',count,'months',240,'monthly_rate',0.006,
        'down_due',due,'first_due',expected_first,'balloon_total',80000,'balloon_count',4,'amortization_method',method,
        'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','flex','base_amount',400000,
          'entry_discount_version',1,'entry_base_pct',0.1));
      quote:=private.quote_commercial_proposal_price(policy,terms);
      terms:=terms||jsonb_build_object('sale_price',(quote->>'net_amount')::numeric,'down_payment',(quote->>'entry_net_amount')::numeric);
      result:=private.build_commercial_proposal_plan(policy,terms);
      select min((row->>'due_date')::date) into actual_first from jsonb_array_elements(result->'payment_plan') row where row->>'installment_type'='mensal';
      assert actual_first=expected_first and actual_first>last_entry,'Monthly financing overlaps entry';
      assert (result->>'principal')::numeric=280000,'Financed principal changed';
      assert (result->>'monthly_rate')::numeric=0.006 and (result->>'down_rate')::numeric=0,'Interest changed';
      assert (quote->>'entry_discount_amount')::numeric=(array[4000,3200,2400,1600,800,0]::numeric[])[count],'Entry discount changed';
      assert result->'plan_terms'->>'financing_start_rule' is null,'Canonical terms still state parallel financing';
      begin
        perform private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('first_due',last_entry));
        raise exception 'Monthly financing before entry completion accepted' using errcode='XX000';
      exception when raise_exception then
        if sqlerrm not like 'O saldo mensal deve começar no mês seguinte%' then raise; end if;
      end;
    end loop;
  end loop;
end $test$;
