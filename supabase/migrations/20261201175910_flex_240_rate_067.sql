-- Authorized commercial adjustment: Flex up to 240 months at 0.67% monthly.
-- The Investor/Constructor tiers and saved proposal/contract snapshots stay intact.
do $migration$
declare
  old_policy public.crm_negotiation_parameters;
  new_policy public.crm_negotiation_parameters;
  next_tiers jsonb;
  next_description text;
  tier_count integer;
  previous_rate numeric;
begin
  select p.* into strict old_policy
  from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active
  for update of p;

  if old_policy.parameters->'proposal_calculation_version' is distinct from '2'::jsonb
     or old_policy.parameters->'proposal_plans'->'flex'->'enabled' is distinct from 'true'::jsonb
     or jsonb_typeof(old_policy.parameters->'interest_rate_tiers') is distinct from 'array' then
    raise exception 'A política Solaris precisa estar na versão 2 com o Flex ativo.';
  end if;

  select count(*),min((tier->>'monthly_interest_rate')::numeric)
    into tier_count,previous_rate
  from jsonb_array_elements(old_policy.parameters->'interest_rate_tiers') tier
  where (tier->>'max_installments')::integer=240;
  if tier_count<>1 or previous_rate is null or previous_rate not in (0.0085,0.0067) then
    raise exception 'A faixa Flex de 240 meses mudou. Revise a política antes de aplicar 0,67%%.';
  end if;

  select jsonb_agg(case when (tier->>'max_installments')::integer=240
    then jsonb_set(tier,'{monthly_interest_rate}','0.0067'::jsonb,false)
    else tier end order by ordinal)
    into next_tiers
  from jsonb_array_elements(old_policy.parameters->'interest_rate_tiers') with ordinality item(tier,ordinal);

  next_description:=replace(coalesce(old_policy.description,''),'0,85% a.m. até 240x','0,67% a.m. até 240x');
  if position('0,67% a.m. até 240x' in next_description)=0 then
    raise exception 'A descrição comercial mudou. Revise o texto da faixa Flex de 240 meses.';
  end if;
  if next_tiers=old_policy.parameters->'interest_rate_tiers'
     and next_description=old_policy.description then
    return;
  end if;

  update public.crm_negotiation_parameters
  set parameters=jsonb_set(old_policy.parameters,'{interest_rate_tiers}',next_tiers,false),
      description=next_description,updated_at=now()
  where id=old_policy.id
  returning * into strict new_policy;

  insert into public.audit_logs(organization_id,user_id,action,entity,entity_id,old_data,new_data)
  values(new_policy.organization_id,auth.uid(),'flex_240_rate_067_enabled','crm_negotiation_parameters',
    new_policy.id::text,to_jsonb(old_policy)-'created_by'-'updated_by',to_jsonb(new_policy)-'created_by'-'updated_by');
end $migration$;
