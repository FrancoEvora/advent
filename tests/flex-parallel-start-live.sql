-- Read-only verification: synthetic calculations, no proposals or customer writes.
do $test$
declare
  policy public.crm_negotiation_parameters; legacy public.crm_negotiation_parameters;
  reference_date date:=(now() at time zone 'America/Sao_Paulo')::date;
  terms jsonb; quote jsonb; result jsonb; changed jsonb; count integer; method text;
  first_monthly date; first_entry date; expected_discount numeric;
begin
  select p.* into strict policy from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active;
  assert policy.parameters#>>'{proposal_plans,flex,financing_start_rule}'='proposal_plus_30_days','Flex schedule not active';
  assert policy.parameters#>>'{proposal_plans,investidor,financing_start_rule}' is null,'Constructor schedule changed';
  assert policy.parameters#>>'{proposal_plans,safra,financing_start_rule}' is null,'Safra schedule changed';
  foreach method in array array['price','sacoc'] loop
    for count in 1..6 loop
      expected_discount:=(array[4000,3200,2400,1600,800,0]::numeric[])[count];
      terms:=jsonb_build_object('commercial_plan','flex','down_count',count,'months',240,'monthly_rate',0.006,
        'financing_start_rule','proposal_plus_30_days','schedule_reference_date',reference_date,
        'down_due',case when count=1 then reference_date else reference_date+30 end,
        'first_due',reference_date+30,'balloon_total',80000,'balloon_count',4,'amortization_method',method,
        'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','flex','base_amount',400000,
          'entry_discount_version',1,'entry_base_pct',0.1));
      quote:=private.quote_commercial_proposal_price(policy,terms);
      terms:=terms||jsonb_build_object('sale_price',(quote->>'net_amount')::numeric,'down_payment',(quote->>'entry_net_amount')::numeric);
      result:=private.build_commercial_proposal_plan(policy,terms);
      assert (quote->>'entry_discount_amount')::numeric=expected_discount,'Entry benefit changed';
      assert (result->>'principal')::numeric=280000,'Financed principal changed';
      assert (result->>'monthly_rate')::numeric=0.006 and (result->>'grace_months')::integer=0,'Rate or grace changed';
      select min((r->>'due_date')::date) into first_monthly from jsonb_array_elements(result->'payment_plan') r where r->>'installment_type'='mensal';
      assert first_monthly=reference_date+30,'First monthly depends on entry count';
      if count>1 then
        select min((r->>'due_date')::date) into first_entry from jsonb_array_elements(result->'payment_plan') r where r->>'installment_type'='entrada';
        assert first_entry=first_monthly,'Entry and financing do not overlap';
      end if;
      assert result->'plan_terms'->>'financing_start_rule'='proposal_plus_30_days','Canonical rule missing';
      foreach changed in array array[
        terms-'financing_start_rule', terms-'schedule_reference_date',
        terms||jsonb_build_object('schedule_reference_date',reference_date-1),
        terms||jsonb_build_object('first_due',reference_date+31),
        terms||jsonb_build_object('first_due',reference_date+29),
        terms||jsonb_build_object('first_due',reference_date+180),
        terms-'first_due'
      ] loop
        begin
          perform private.build_commercial_proposal_plan(policy,changed);
          raise exception 'Invalid Flex schedule accepted' using errcode='XX000';
        exception when raise_exception then
          if sqlerrm not like 'A regra de início do Flex mudou%' and sqlerrm not like 'No Flex, a primeira mensal deve vencer%' then raise; end if;
        end;
      end loop;
    end loop;
  end loop;
  legacy:=policy;
  legacy.parameters:=legacy.parameters#-'{proposal_plans,flex,financing_start_rule}';
  result:=private.build_commercial_proposal_plan(legacy,(terms-'financing_start_rule'-'schedule_reference_date')||jsonb_build_object('first_due',reference_date+365));
  assert result->'plan_terms'->>'financing_start_rule' is null,'Legacy policy acquired new rule';
  legacy:=policy; legacy.grace_months:=1;
  begin
    perform private.build_commercial_proposal_plan(legacy,terms);
    raise exception 'Extra grace accepted' using errcode='XX000';
  exception when raise_exception then
    if sqlerrm not like 'A regra de início do Flex mudou%' then raise; end if;
  end;
end $test$;
