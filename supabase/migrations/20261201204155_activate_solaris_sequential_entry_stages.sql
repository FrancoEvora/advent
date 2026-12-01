-- Activate after deployment: entry completes before any subsequent payment stage.
do $migration$
declare
  old_policy public.crm_negotiation_parameters;
  new_policy public.crm_negotiation_parameters;
  next_parameters jsonb;
  next_description text;
begin
  select p.* into strict old_policy from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active for update of p;
  if old_policy.parameters#>'{proposal_plans,investidor,enabled}' is distinct from 'true'::jsonb
    or old_policy.parameters#>>'{proposal_plans,flex,financing_start_rule}' is not null then
    raise exception 'Revise a habilitação do Construtor e o início do Flex após a entrada.';
  end if;
  next_parameters:=jsonb_set(old_policy.parameters,'{proposal_plans,investidor,construction_start_rule}','"after_entry"'::jsonb,true);
  next_description:=coalesce(old_policy.description,'');
  if position('Entrada antes das demais etapas:' in next_description)=0 then
    next_description:=next_description||' Entrada antes das demais etapas: em todos os planos com entrada, os pagamentos seguintes vencem somente após a última parcela da entrada. No Flex, mensais a partir do mês seguinte; no Construtor, obras a partir do mês seguinte à última entrada e saldo financiado após a última parcela de obras; no Safra, os balões anuais respeitam o término da entrada. Juros, descontos e percentuais permanecem conforme as condições de cada plano.';
  end if;
  if next_parameters=old_policy.parameters and next_description=old_policy.description then return; end if;
  update public.crm_negotiation_parameters set parameters=next_parameters,description=next_description,updated_at=now()
  where id=old_policy.id returning * into strict new_policy;
  insert into public.audit_logs(organization_id,user_id,action,entity,entity_id,old_data,new_data)
  values(new_policy.organization_id,auth.uid(),'sequential_entry_stages_enabled','crm_negotiation_parameters',
    new_policy.id::text,to_jsonb(old_policy)-'created_by'-'updated_by',to_jsonb(new_policy)-'created_by'-'updated_by');
end $migration$;
