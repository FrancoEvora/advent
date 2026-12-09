-- Read-only contract regression against the actual broker RPC and server resolver.
-- Selects no customer data into the result and creates no proposals or reservations.
do $test$
declare
  organization uuid := '041758e2-bc13-4614-8f06-a92fde19c9f8';
  broker uuid; context jsonb; visible jsonb; source public.crm_negotiation_parameters;
  browser_policy public.crm_negotiation_parameters; unit_row public.crm_inventory_units;
  browser_effective public.crm_negotiation_parameters; server_effective public.crm_negotiation_parameters;
  code text; checks integer := 0;
begin
  select user_id into strict broker from public.organization_members
    where organization_id=organization and active and role='corretor' order by user_id limit 1;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',broker,'role','authenticated')::text,true);
  set local role authenticated;
  context := public.get_broker_commercial_context(organization);
  reset role;
  for source in select * from public.crm_negotiation_parameters
    where organization_id=organization and active and parameters ? 'block_interest_rates'
      and (valid_from is null or valid_from<=current_date) and (valid_until is null or valid_until>=current_date)
  loop
    select value into strict visible from jsonb_array_elements(context->'policies') where value->>'id'=source.id::text;
    assert visible->'parameters'->'block_interest_rates' is not distinct from source.parameters->'block_interest_rates',
      'Broker RPC omitted the block financing conditions';
    assert not (visible ?| array['max_discount_pct','admin_approval_discount_pct','minimum_price']),
      'Broker RPC exposed internal approval thresholds';
    browser_policy := jsonb_populate_record(null::public.crm_negotiation_parameters,visible);
    browser_policy.organization_id := source.organization_id;
    for unit_row in select * from public.crm_inventory_units where project_id=source.project_id and active loop
      foreach code in array array['flex','investidor'] loop
        browser_effective := private.proposal_effective_policy(private.commercial_policy_for_unit(browser_policy,unit_row),code);
        server_effective := private.proposal_effective_policy(private.commercial_policy_for_unit(source,unit_row),code);
        assert private.commercial_monthly_rate(browser_effective,180)=private.commercial_monthly_rate(server_effective,180),
          'Broker/server rate mismatch';
        checks := checks+1;
      end loop;
    end loop;
  end loop;
  assert checks>0,'No block-specific policies checked';
  perform set_config('app.broker_block_rate_check_count',checks::text,true);
end $test$;
select current_setting('app.broker_block_rate_check_count')::integer checked_unit_plan_pairs,
  'PASS: real broker RPC includes scoped rates and matches the canonical server calculation' result;
