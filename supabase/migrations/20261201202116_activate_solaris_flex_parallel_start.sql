-- Activate after the simulator with simultaneous entry/monthly totals is live.
do $migration$
declare
  old_policy public.crm_negotiation_parameters;
  new_policy public.crm_negotiation_parameters;
  next_parameters jsonb;
  next_description text;
begin
  select p.* into strict old_policy
  from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active
  for update of p;
  if old_policy.parameters->'proposal_calculation_version' is distinct from '2'::jsonb
    or old_policy.parameters#>'{proposal_plans,flex,enabled}' is distinct from 'true'::jsonb
    or old_policy.parameters#>'{proposal_plans,flex,entry_discount_max_pct}' is distinct from '0.1'::jsonb
    or old_policy.grace_months is distinct from 0 then
    raise exception 'Revise o cálculo, os descontos e a carência antes de habilitar o início do Flex em 30 dias.';
  end if;
  next_parameters:=jsonb_set(old_policy.parameters,'{proposal_plans,flex,financing_start_rule}','"proposal_plus_30_days"'::jsonb,true);
  next_description:=coalesce(old_policy.description,'');
  if position('Início do saldo Flex em 30 dias:' in next_description)=0 then
    next_description:=next_description||' Início do saldo Flex em 30 dias: a primeira mensal vence 30 dias após a data da proposta, independentemente da quantidade de parcelas da entrada, sem carência adicional. Entrada parcelada e financiamento são pagos em paralelo; o simulador informa a soma das cobranças em cada mês. O Construtor mantém o saldo após a entrada e as obras; as condições do Safra permanecem próprias.';
  end if;
  if next_parameters=old_policy.parameters and next_description=old_policy.description then return; end if;
  update public.crm_negotiation_parameters
  set parameters=next_parameters,description=next_description,updated_at=now()
  where id=old_policy.id returning * into strict new_policy;
  insert into public.audit_logs(organization_id,user_id,action,entity,entity_id,old_data,new_data)
  values(new_policy.organization_id,auth.uid(),'flex_parallel_start_enabled','crm_negotiation_parameters',
    new_policy.id::text,to_jsonb(old_policy)-'created_by'-'updated_by',to_jsonb(new_policy)-'created_by'-'updated_by');
end $migration$;
