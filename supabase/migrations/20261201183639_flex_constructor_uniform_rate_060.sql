-- Authorized adjustment: 0.60% monthly for every Flex and Constructor financing term.
-- Entry, construction, discounts, indexation and saved schedules retain their terms.
do $migration$
declare
  old_policy public.crm_negotiation_parameters;
  new_policy public.crm_negotiation_parameters;
  next_parameters jsonb;
  flex_tiers jsonb;
  constructor_tiers jsonb;
  next_description text;
begin
  select p.* into strict old_policy
  from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active
  for update of p;

  if old_policy.parameters->'proposal_calculation_version' is distinct from '2'::jsonb
     or old_policy.parameters->'proposal_plans'->'flex'->'enabled' is distinct from 'true'::jsonb
     or old_policy.parameters->'proposal_plans'->'investidor'->'enabled' is distinct from 'true'::jsonb
     or jsonb_typeof(old_policy.parameters->'interest_rate_tiers') is distinct from 'array'
     or jsonb_typeof(old_policy.parameters#>'{proposal_plans,investidor,interest_rate_tiers}') is distinct from 'array' then
    raise exception 'A política Solaris precisa estar na versão 2 com Flex e Construtor ativos.';
  end if;
  if (select jsonb_agg(tier->'max_installments' order by ordinal)
      from jsonb_array_elements(old_policy.parameters->'interest_rate_tiers') with ordinality t(tier,ordinal))
      is distinct from '[96,120,180,240]'::jsonb
     or (select jsonb_agg(tier->'max_installments' order by ordinal)
      from jsonb_array_elements(old_policy.parameters#>'{proposal_plans,investidor,interest_rate_tiers}') with ordinality t(tier,ordinal))
      is distinct from '[120,180,240]'::jsonb then
    raise exception 'Os prazos comerciais mudaram. Revise a política antes de unificar as taxas.';
  end if;

  select jsonb_agg(jsonb_set(tier,'{monthly_interest_rate}','0.006'::jsonb) order by ordinal)
    into flex_tiers
  from jsonb_array_elements(old_policy.parameters->'interest_rate_tiers') with ordinality t(tier,ordinal);
  select jsonb_agg(jsonb_set(tier,'{monthly_interest_rate}','0.006'::jsonb) order by ordinal)
    into constructor_tiers
  from jsonb_array_elements(old_policy.parameters#>'{proposal_plans,investidor,interest_rate_tiers}') with ordinality t(tier,ordinal);
  next_parameters:=jsonb_set(jsonb_set(old_policy.parameters,'{interest_rate_tiers}',flex_tiers,false),
    '{proposal_plans,investidor,interest_rate_tiers}',constructor_tiers,false);
  next_description:=replace(replace(coalesce(old_policy.description,''),
    'Flex em até 240 parcelas: 0,33% a.m. até 96x, 0,50% a.m. até 120x, 0,60% a.m. até 180x e 0,67% a.m. até 240x;',
    'Flex em até 240 parcelas, com juros de 0,60% a.m. em todos os prazos;'),
    'saldo de 70% em 120, 180 ou 240 parcelas.',
    'saldo de 70% em 120, 180 ou 240 parcelas, com juros de 0,60% a.m. em todos os prazos.');
  if position('Flex em até 240 parcelas, com juros de 0,60% a.m. em todos os prazos;' in next_description)=0
     or position('saldo de 70% em 120, 180 ou 240 parcelas, com juros de 0,60% a.m. em todos os prazos.' in next_description)=0 then
    raise exception 'A descrição comercial mudou. Revise o texto antes de aplicar a taxa única.';
  end if;
  if old_policy.monthly_interest_rate=0.006 and next_parameters=old_policy.parameters
     and next_description=old_policy.description then return; end if;

  update public.crm_negotiation_parameters
  set monthly_interest_rate=0.006,parameters=next_parameters,description=next_description,updated_at=now()
  where id=old_policy.id returning * into strict new_policy;
  insert into public.audit_logs(organization_id,user_id,action,entity,entity_id,old_data,new_data)
  values(new_policy.organization_id,auth.uid(),'flex_constructor_uniform_rate_060_enabled',
    'crm_negotiation_parameters',new_policy.id::text,
    to_jsonb(old_policy)-'created_by'-'updated_by',to_jsonb(new_policy)-'created_by'-'updated_by');
end $migration$;
