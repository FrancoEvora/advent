-- Read-only regression against the current Solaris commercial policy.
-- Synthetic calculations only: no customer, proposal or reservation writes.
do $test$
declare
  policy public.crm_negotiation_parameters;
  terms jsonb; result jsonb; selected_row jsonb; method text;
  due date:=make_date(extract(year from current_date)::integer+1,1,31);
begin
  select p.* into strict policy
  from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active;

  assert private.commercial_monthly_rate(policy,96)=0.0033,'Flex 96 changed';
  assert private.commercial_monthly_rate(policy,120)=0.005,'Flex 120 changed';
  assert private.commercial_monthly_rate(policy,180)=0.006,'Flex 180 changed';
  assert private.commercial_monthly_rate(policy,240)=0.0067,'Flex 240 must use 0.67% monthly';
  assert (select (tier->>'monthly_interest_rate')::numeric from jsonb_array_elements(
    policy.parameters->'proposal_plans'->'investidor'->'interest_rate_tiers') tier
    where (tier->>'max_installments')::integer=240)=0.0085,'Constructor 240 must retain 0.85%';

  terms:=jsonb_build_object('commercial_plan','flex','sale_price',100000,'down_payment',0,'down_count',1,
    'months',240,'monthly_rate',0.0067,'down_due',due,'first_due',(due+interval '1 month')::date,
    'balloon_total',0,'balloon_count',0,'amortization_method','price',
    'pricing',jsonb_build_object('calculation_version',2,'commercial_plan','flex','base_amount',100000));
  result:=private.build_commercial_proposal_plan(policy,terms);
  assert jsonb_array_length(result->'payment_plan')=240,'Flex 240 schedule length mismatch';
  assert (result->'payment_plan'->0->>'amount')::numeric=838.93,'Flex Price payment mismatch';
  assert (result->>'principal')::numeric=100000 and (result->>'monthly_rate')::numeric=0.0067,'Flex principal/rate mismatch';
  result:=private.build_commercial_proposal_plan(policy,terms||'{"amortization_method":"sacoc"}'::jsonb);
  assert (result->'payment_plan'->0->>'amount')::numeric=419.46,'Flex SACOC first payment mismatch';
  assert (result->'payment_plan'->239->>'amount')::numeric=2069.21,'Flex SACOC last payment mismatch';

  terms:=terms||'{"balloon_total":20000,"balloon_count":2}'::jsonb;
  foreach method in array array['price','sacoc'] loop
    result:=private.build_commercial_proposal_plan(policy,terms||jsonb_build_object('amortization_method',method));
    assert (result->>'principal')::numeric=80000,'Balloon principal was charged in monthly installments';
    select value into selected_row from jsonb_array_elements(result->'payment_plan')
      where value->>'installment_type'='balao' order by (value->>'installment_number')::integer limit 1;
    assert (selected_row->>'principal_amount')::numeric=10000
      and (selected_row->>'amount')::numeric=10834.30
      and (selected_row->>'interest_amount')::numeric=834.30,'First balloon must use the new monthly rate';
    select value into selected_row from jsonb_array_elements(result->'payment_plan')
      where value->>'installment_type'='balao' order by (value->>'installment_number')::integer desc limit 1;
    assert (selected_row->>'principal_amount')::numeric=10000
      and (selected_row->>'amount')::numeric=11738.20
      and (selected_row->>'interest_amount')::numeric=1738.20,'Second balloon must use the new monthly rate';
  end loop;
  begin
    perform private.build_commercial_proposal_plan(policy,terms||'{"monthly_rate":0.0085}'::jsonb);
    raise exception 'A stale Flex rate was accepted' using errcode='XX000';
  exception when raise_exception then
    if sqlerrm not like 'A taxa mudou%' then raise; end if;
  end;
end $test$;
