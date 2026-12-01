-- Read-only synthetic schedules; no proposals, customers or contracts are written.
do $test$
declare
  policy public.crm_negotiation_parameters; terms jsonb; quote jsonb; result jsonb; bad jsonb;
  count integer; works integer; code text; last_entry date; works_first date; first_balance date;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
begin
  select p.* into strict policy from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active;
  assert policy.parameters#>>'{proposal_plans,investidor,construction_start_rule}'='after_entry','Sequential works not active';
  assert policy.parameters#>>'{proposal_plans,flex,financing_start_rule}' is null,'Flex still overlaps entry';
  for count in 1..6 loop
    last_entry:=(due+make_interval(months=>count-1))::date;
    works_first:=(last_entry+interval '1 month')::date;
    foreach works in array array[1,12,24] loop
      first_balance:=(((works_first+make_interval(months=>works-1))::date)+interval '1 month')::date;
      terms:=jsonb_build_object('commercial_plan','investidor','down_count',count,'months',240,'monthly_rate',0.006,
        'down_due',due,'first_due',first_balance,'construction_count',works,'construction_first_due',works_first,
        'balloon_total',case when works=24 then 38400 else 0 end,'balloon_count',case when works=24 then 4 else 0 end,'amortization_method','price',
        'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','investidor','base_amount',400000,'entry_discount_version',1,'entry_base_pct',0.1));
      quote:=private.quote_commercial_proposal_price(policy,terms);
      terms:=terms||jsonb_build_object('sale_price',(quote->>'net_amount')::numeric,'down_payment',(quote->>'entry_net_amount')::numeric);
      result:=private.build_commercial_proposal_plan(policy,terms);
      assert result->'plan_terms'->>'construction_start_rule'='after_entry','Canonical stage rule missing';
      assert not exists(select 1 from jsonb_array_elements(result->'payment_plan') row
        where row->>'installment_type'<>'entrada' and (row->>'due_date')::date<=last_entry),'Payment overlaps entry';
      assert (select min((row->>'due_date')::date) from jsonb_array_elements(result->'payment_plan') row where row->>'installment_type'='reforco')=works_first,'Wrong works start';
      assert (select min((row->>'due_date')::date) from jsonb_array_elements(result->'payment_plan') row where row->>'installment_type'='mensal')=first_balance,'Wrong balance start';
      assert (result->>'principal')::numeric=280000 and (result->>'monthly_rate')::numeric=0.006,'Financing amounts changed';
      assert (quote->>'entry_discount_amount')::numeric=(array[4000,3200,2400,1600,800,0]::numeric[])[count],'Entry discounts changed';
      begin
        perform private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('construction_first_due',last_entry));
        raise exception 'Overlapping works accepted' using errcode='XX000';
      exception when raise_exception then
        if sqlerrm not like 'No Plano Construtor, a primeira parcela de obras deve vencer%' then raise; end if;
      end;
    end loop;
  end loop;
  terms:=jsonb_build_object('commercial_plan','safra','down_count',1,'months',0,'monthly_rate',0,'down_due',due,
    'first_balloon_due',(due+interval '12 months')::date,'balloon_count',4,'amortization_method','price',
    'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','safra','base_amount',400000));
  quote:=private.quote_commercial_proposal_price(policy,terms);
  terms:=terms||jsonb_build_object('sale_price',(quote->>'net_amount')::numeric,'down_payment',40000,'balloon_total',(quote->>'net_amount')::numeric-40000);
  result:=private.build_commercial_proposal_plan(policy,terms);
  assert not exists(select 1 from jsonb_array_elements(result->'payment_plan') row where row->>'installment_type'<>'entrada' and (row->>'due_date')::date<=due),'Safra overlaps entry';
  begin
    perform private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('first_balloon_due',due));
    raise exception 'Early Safra balloon accepted' using errcode='XX000';
  exception when raise_exception then
    if sqlerrm not like 'O primeiro balão de safra deve vencer%' then raise; end if;
  end;
end $test$;
