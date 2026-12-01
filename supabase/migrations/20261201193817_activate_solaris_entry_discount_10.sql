-- Activate only after the compatible entry discount frontend is deployed.
do $migration$
declare
  old_policy public.crm_negotiation_parameters;
  new_policy public.crm_negotiation_parameters;
  next_parameters jsonb;
  next_description text;
  entry_config jsonb:='{"entry_discount_max_pct":0.1,"entry_discount_max_installments":6}'::jsonb;
begin
  select p.* into strict old_policy
  from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active
  for update of p;
  if old_policy.parameters->'proposal_calculation_version' is distinct from '2'::jsonb
    or old_policy.parameters#>'{proposal_plans,flex,enabled}' is distinct from 'true'::jsonb
    or old_policy.parameters#>'{proposal_plans,investidor,enabled}' is distinct from 'true'::jsonb
    or old_policy.max_down_payment_installments<>6
    or old_policy.parameters#>'{proposal_plans,investidor,max_down_payment_installments}' is distinct from '6'::jsonb then
    raise exception 'Revise os planos e os limites de entrada antes de habilitar o desconto.';
  end if;
  next_parameters:=jsonb_set(jsonb_set(old_policy.parameters,
    '{proposal_plans,flex}',(old_policy.parameters#>'{proposal_plans,flex}')||entry_config,false),
    '{proposal_plans,investidor}',(old_policy.parameters#>'{proposal_plans,investidor}')||entry_config,false);
  next_parameters:=jsonb_set(next_parameters,'{down_payment_options}',
    '[{"label":"Entrada em até 6x sem juros; desconto de 10% em 1x, reduzido proporcionalmente até zero em 6x","installments":6,"monthly_interest_rate":0}]'::jsonb,false);
  next_description:=coalesce(old_policy.description,'');
  if position('Desconto na entrada Flex e Construtor:' in next_description)=0 then
    next_description:=next_description||' Desconto na entrada Flex e Construtor: 10% em 1x, 8% em 2x, 6% em 3x, 4% em 4x, 2% em 5x e 0% em 6x, sem juros na entrada. O desconto incide somente sobre a entrada-base, reduz o preço líquido e não aumenta o saldo financiado. No Construtor, soma-se ao desconto das obras, cada um sobre sua própria etapa.';
  end if;
  if next_parameters=old_policy.parameters and next_description=old_policy.description
    and old_policy.down_payment_interest_rate=0 then return; end if;
  update public.crm_negotiation_parameters
  set parameters=next_parameters,description=next_description,down_payment_interest_rate=0,updated_at=now()
  where id=old_policy.id returning * into strict new_policy;
  insert into public.audit_logs(organization_id,user_id,action,entity,entity_id,old_data,new_data)
  values(new_policy.organization_id,auth.uid(),'entry_discount_10_enabled','crm_negotiation_parameters',
    new_policy.id::text,to_jsonb(old_policy)-'created_by'-'updated_by',to_jsonb(new_policy)-'created_by'-'updated_by');
end $migration$;
