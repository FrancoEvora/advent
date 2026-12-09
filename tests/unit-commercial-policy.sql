-- Read-only numeric regression: composite values only; no customer or stock writes.
do $test$
declare
  original public.crm_negotiation_parameters;
  policy public.crm_negotiation_parameters;
  resolved public.crm_negotiation_parameters;
  effective public.crm_negotiation_parameters;
  unit_row public.crm_inventory_units;
  block text; code text; rate numeric; terms jsonb; quote jsonb; result jsonb;
  first_monthly numeric; principal numeric;
  due date := make_date(extract(year from current_date)::integer+1,1,31);
begin
  select * into strict original from public.crm_negotiation_parameters
    where id='ce10598f-90f4-4c73-80b2-2176ce84d5c2';
  select * into strict unit_row from public.crm_inventory_units
    where project_id=original.project_id and unit_code='SOL-C-06';
  policy := original;
  policy.parameters := policy.parameters || '{"block_interest_rates":{"C":0.003}}'::jsonb;
  foreach block in array array['C','A'] loop
    unit_row.block_code := block;
    resolved := private.commercial_policy_for_unit(policy,unit_row);
    rate := case when block='C' then 0.003 else original.monthly_interest_rate end;
    foreach code in array array['flex','investidor'] loop
      effective := private.proposal_effective_policy(resolved,code);
      assert private.commercial_monthly_rate(effective,180)=rate,'Wrong scoped rate';
      assert private.commercial_entry_rate(effective,6)=0,'Entry stopped being interest-free';
      terms := jsonb_build_object('commercial_plan',code,'down_count',6,'months',180,'monthly_rate',rate,
        'amortization_method','price','down_due',due,'first_due',(due+interval '6 months')::date,
        'balloon_count',0,'balloon_total',0,'construction_count',24,
        'construction_first_due',(due+interval '6 months')::date,
        'pricing',jsonb_build_object('calculation_version',2,'commercial_plan',code,'base_amount',396000,
          'entry_discount_version',1,'entry_base_pct',0.1));
      if code='investidor' then terms:=terms||jsonb_build_object('first_due',(due+interval '30 months')::date); end if;
      quote:=private.quote_commercial_proposal_price(resolved,terms);
      terms:=terms||jsonb_build_object('sale_price',(quote->>'net_amount')::numeric,
        'down_payment',(quote->>'entry_net_amount')::numeric);
      result:=private.build_commercial_proposal_plan(resolved,terms);
      assert (result->>'monthly_rate')::numeric=rate,'Canonical schedule has wrong rate';
      principal:=case when code='investidor' then 277200 else 356400 end;
      select (row->>'amount')::numeric into first_monthly from jsonb_array_elements(result->'payment_plan') row
        where row->>'installment_type'='mensal' order by (row->>'installment_number')::integer limit 1;
      assert first_monthly=round(principal*rate/(1-power(1+rate,-180)),2),'Price payment does not match the block rate';
    end loop;
    foreach code in array array['safra','a_vista'] loop
      effective:=private.proposal_effective_policy(resolved,code);
      assert effective.monthly_interest_rate=0,'Interest-free modality changed';
    end loop;
  end loop;
  unit_row.project_id:=gen_random_uuid();
  assert to_jsonb(private.commercial_policy_for_unit(policy,unit_row))=to_jsonb(policy),'Override leaked to another project';
  assert to_jsonb(original)=(select to_jsonb(p) from public.crm_negotiation_parameters p where id=original.id),'Read-only regression mutated policy';
end $test$;
select 'PASS: scoped Flex/Construtor calculations, unchanged other blocks and interest-free phases' result;
