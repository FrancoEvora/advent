-- Entry discount capability. Activation follows the compatible frontend deployment.
-- Existing submitted proposals keep their frozen schedules and pricing.
create or replace function private.quote_commercial_proposal_price(
  base_policy public.crm_negotiation_parameters, terms jsonb
)
returns jsonb language plpgsql immutable set search_path='' as $function$
declare
  code text:=coalesce(nullif(terms->>'commercial_plan',''),'flex');
  config jsonb; base_amount numeric; discount_rate numeric:=0; discount_amount numeric:=0;
  construction_base numeric:=0; construction_rate numeric:=0; construction_discount numeric:=0;
  max_count integer; selected_count integer; max_discount numeric; net_amount numeric;
  interest_mode text:='none';
  entry_details jsonb:='{}'::jsonb; entry_pct numeric; entry_base numeric; entry_discount numeric; entry_rate numeric;
begin
  if jsonb_typeof(terms->'pricing') is distinct from 'object'
     or terms->'pricing'->'calculation_version' is distinct from '2'::jsonb
     or terms->'pricing'->>'commercial_plan' is distinct from code then
    raise exception 'As condições comerciais foram atualizadas. Recalcule a proposta antes de enviar.';
  end if;
  perform private.proposal_effective_policy(base_policy,code);
  config:=base_policy.parameters->'proposal_plans'->code;
  base_amount:=(terms->'pricing'->>'base_amount')::numeric;
  if base_amount is null or base_amount::text in ('NaN','Infinity','-Infinity')
     or base_amount<0.01 or base_amount>1000000000 then
    raise exception 'Informe um valor base válido antes do desconto do plano.';
  end if;
  base_amount:=round(base_amount,2);
  if code='a_vista' then
    discount_rate:=(config->>'discount_pct')::numeric;
    discount_amount:=round(base_amount*discount_rate,2);
  elsif code='safra' then
    max_count:=(config->>'max_balloon_count')::integer;
    max_discount:=(config->>'max_discount_pct')::numeric;
    selected_count:=(terms->>'balloon_count')::integer;
    if max_count is null or max_count not between 2 and 4
       or max_discount is null or max_discount not between 0 and 1
       or selected_count is null or selected_count not between 1 and max_count then
      raise exception 'No Plano Safra, selecione de um a quatro balões anuais.';
    end if;
    discount_rate:=max_discount*(max_count-selected_count)/(max_count-1);
    discount_amount:=round(base_amount*max_discount*(max_count-selected_count)/(max_count-1),2);
  elsif code='investidor' then
    max_count:=(config->>'max_construction_installments')::integer;
    selected_count:=(terms->>'construction_count')::integer;
    max_discount:=(config->>'construction_discount_max_pct')::numeric;
    if max_count is null or max_count<2 or max_discount is null or max_discount not between 0 and 1
       or selected_count is null or selected_count not between 1 and max_count then
      raise exception 'Revise o prazo e a política de desconto da etapa de obras.';
    end if;
    construction_base:=round(base_amount*(config->>'construction_pct')::numeric,2);
    construction_rate:=max_discount*(max_count-selected_count)/(max_count-1);
    construction_discount:=round(construction_base*max_discount*(max_count-selected_count)/(max_count-1),2);
    discount_rate:=construction_rate*(config->>'construction_pct')::numeric;
    discount_amount:=construction_discount;
  elsif code='flex' then
    if config->>'balloon_interest_mode' is distinct from 'compound_monthly' then
      raise exception 'A política de juros dos balões precisa ser revisada pela Diretoria.';
    end if;
    interest_mode:='compound_monthly';
  else
    raise exception 'Modalidade comercial inválida.';
  end if;
  if code in ('flex','investidor') and config ? 'entry_discount_max_pct' then
    if terms->'pricing'->'entry_discount_version' is distinct from '1'::jsonb then
      raise exception 'O desconto da entrada mudou. Atualize a página e recalcule a proposta.';
    end if;
    max_count:=(config->>'entry_discount_max_installments')::integer;
    selected_count:=(terms->>'down_count')::integer;
    max_discount:=(config->>'entry_discount_max_pct')::numeric;
    entry_pct:=(terms->'pricing'->>'entry_base_pct')::numeric;
    if max_count is null or max_count not between 2 and 36
      or selected_count is null or selected_count not between 1 and max_count
      or max_discount is null or max_discount::text in ('NaN','Infinity','-Infinity') or max_discount not between 0 and 1
      or entry_pct is null or entry_pct::text in ('NaN','Infinity','-Infinity') or entry_pct not between 0 and 1
      or entry_pct<coalesce(base_policy.min_down_payment_pct,0)
      or (code='investidor' and entry_pct is distinct from (config->>'down_payment_pct')::numeric) then
      raise exception 'Revise o percentual e o prazo da entrada com desconto.';
    end if;
    entry_base:=round(base_amount*entry_pct,2);
    entry_rate:=max_discount*(max_count-selected_count)/(max_count-1);
    entry_discount:=round(entry_base*max_discount*(max_count-selected_count)/(max_count-1),2);
    entry_details:=jsonb_build_object('entry_discount_version',1,'entry_base_pct',entry_pct,
      'entry_base_amount',entry_base,'entry_installments',selected_count,'entry_discount_rate',entry_rate,
      'entry_discount_amount',entry_discount,'entry_net_amount',entry_base-entry_discount);
    discount_amount:=round(discount_amount+entry_discount,2);
    discount_rate:=discount_amount/base_amount;
  end if;
  net_amount:=round(base_amount-discount_amount,2);
  if net_amount<=0 then raise exception 'O desconto do plano deve preservar um valor líquido positivo.'; end if;
  return jsonb_build_object('calculation_version',2,'commercial_plan',code,
    'base_amount',base_amount,'discount_rate',discount_rate,'discount_amount',discount_amount,'net_amount',net_amount,
    'construction_base_amount',construction_base,'construction_discount_rate',construction_rate,
    'construction_discount_amount',construction_discount,'construction_net_amount',round(construction_base-construction_discount,2),
    'balloon_interest_mode',interest_mode)||entry_details;
end $function$;
revoke all on function private.quote_commercial_proposal_price(public.crm_negotiation_parameters,jsonb) from public,anon,authenticated;

create or replace function private.build_commercial_proposal_plan(
  base_policy public.crm_negotiation_parameters, terms jsonb
)
returns jsonb language plpgsql stable set search_path='' as $function$
declare
  code text:=coalesce(nullif(terms->>'commercial_plan',''),'flex');
  quote jsonb; result jsonb; row jsonb; rows jsonb:='[]'::jsonb; canonical jsonb;
  effective public.crm_negotiation_parameters; schedule_terms jsonb;
  base_amount numeric; net_amount numeric; down_amount numeric; balloons numeric;
  construction_net numeric; work_remainder numeric; construction_count integer;
  monthly_rate numeric; principal_amount numeric; amount numeric; balloon_index integer:=0; work_index integer:=0;
  down_due date; method text; has_entry_discount boolean; entry_index integer:=0; entry_count integer; entry_net numeric;
begin
  if jsonb_typeof(terms) is distinct from 'object' then raise exception 'Dados da proposta inválidos.'; end if;
  if base_policy.parameters ? 'proposal_calculation_version'
     and base_policy.parameters->'proposal_calculation_version' not in ('1'::jsonb,'2'::jsonb) then
    raise exception 'Versão de cálculo comercial inválida. Solicite revisão à Diretoria.';
  end if;
  if base_policy.parameters->'proposal_calculation_version' is distinct from '2'::jsonb then
    if code='a_vista' then raise exception 'Pagamento à vista indisponível nesta política comercial.'; end if;
    return private.build_commercial_proposal_plan_v1(base_policy,terms);
  end if;
  quote:=private.quote_commercial_proposal_price(base_policy,terms);
  base_amount:=(quote->>'base_amount')::numeric;
  net_amount:=(quote->>'net_amount')::numeric;
  if round((terms->>'sale_price')::numeric,2) is distinct from net_amount then
    raise exception 'O valor líquido diverge do desconto do plano. Recalcule a proposta antes de enviar.';
  end if;
  down_amount:=round((terms->>'down_payment')::numeric,2);
  balloons:=round(coalesce((terms->>'balloon_total')::numeric,0),2);
  effective:=private.proposal_effective_policy(base_policy,code);
  if code='a_vista' then
    down_due:=(terms->>'down_due')::date;
    method:=coalesce(terms->>'amortization_method','price');
    if method<>'price' or (terms->>'months')::integer is distinct from 0
       or coalesce((terms->>'down_count')::integer,1)<>1 or down_amount is distinct from net_amount
       or coalesce((terms->>'monthly_rate')::numeric,0)<>0
       or balloons<>0 or coalesce((terms->>'balloon_count')::integer,0)<>0
       or down_due is null or not isfinite(down_due) or down_due<(now() at time zone 'America/Sao_Paulo')::date
       or length(coalesce(terms->>'conditions',''))>4000 then
      raise exception 'Pagamento à vista exige uma cobrança única do valor líquido, sem juros ou balões.';
    end if;
    rows:=jsonb_build_array(jsonb_build_object('installment_number',1,'installment_type','entrada','phase','entrada',
      'due_date',down_due,'amount',net_amount));
    canonical:=jsonb_build_object('down_due',down_due,'down_count',1,'first_due',null,'balloon_count',0,
      'first_balloon_due',null,'construction_total',0,'construction_count',0,'construction_first_due',null,'pricing',quote);
    return jsonb_build_object('commercial_plan',code,'payment_plan',rows,'plan_terms',canonical,'pricing',quote,
      'sale_price',net_amount,'down_payment',net_amount,'monthly_rate',0,'down_rate',0,'grace_months',0,
      'months',0,'down_count',1,'balloon_total',0,'principal',0,'construction_total',0,'effective_policy',to_jsonb(effective));
  end if;
  if code='safra' and (down_amount is null or down_amount>=net_amount) then
    raise exception 'No Plano Safra, mantenha saldo em balões anuais; para quitar integralmente, selecione Pagamento à vista.';
  end if;
  -- Build financing from the gross tranches, then discount only the entry/works rows.
  has_entry_discount:=quote->'entry_discount_version'='1'::jsonb;
  entry_net:=(quote->>'entry_net_amount')::numeric;
  entry_count:=(terms->>'down_count')::integer;
  if has_entry_discount and (down_amount is distinct from entry_net
    or private.commercial_entry_rate(effective,entry_count)<>0) then
    raise exception 'A entrada líquida diverge do desconto ou contém juros. Recalcule a proposta.';
  end if;
  schedule_terms:=terms||jsonb_build_object('sale_price',case when code='investidor' or has_entry_discount then base_amount else net_amount end);
  if has_entry_discount then
    schedule_terms:=schedule_terms||jsonb_build_object('down_payment',(quote->>'entry_base_amount')::numeric);
  end if;
  result:=private.build_commercial_proposal_plan_v1(base_policy,schedule_terms);
  monthly_rate:=(result->>'monthly_rate')::numeric;
  construction_net:=(quote->>'construction_net_amount')::numeric;
  construction_count:=coalesce((result->'plan_terms'->>'construction_count')::integer,0);
  if code='investidor' then
    work_remainder:=round(construction_net-balloons,2);
    if construction_net<=0 or work_remainder<0 then raise exception 'Revise os valores líquidos e balões da etapa de obras.'; end if;
  end if;
  for row in select value from jsonb_array_elements(result->'payment_plan') loop
    if has_entry_discount and row->>'installment_type'='entrada' then
      entry_index:=entry_index+1;
      amount:=round(entry_net*entry_index/entry_count,2)-round(entry_net*(entry_index-1)/entry_count,2);
      row:=row||jsonb_build_object('amount',amount);
    elsif code='investidor' and row->>'installment_type'='reforco' then
      work_index:=work_index+1;
      amount:=round(work_remainder*work_index/construction_count,2)-round(work_remainder*(work_index-1)/construction_count,2);
      row:=row||jsonb_build_object('amount',amount);
    elsif code='flex' and row->>'installment_type'='balao' then
      balloon_index:=balloon_index+1;
      principal_amount:=(row->>'amount')::numeric;
      -- Grace changes dates only, consistently with the monthly series.
      amount:=round(principal_amount*power(1+monthly_rate,balloon_index*greatest(effective.balloon_frequency_months,1)),2);
      if amount>1000000000000 or amount<0 then raise exception 'O balão gera valor fora do limite de cálculo.'; end if;
      row:=row||jsonb_build_object('amount',amount,'principal_amount',principal_amount,'interest_amount',round(amount-principal_amount,2));
    end if;
    rows:=rows||jsonb_build_array(row);
  end loop;
  canonical:=(result->'plan_terms')||jsonb_build_object('pricing',quote);
  if code='investidor' then canonical:=canonical||jsonb_build_object('construction_total',construction_net); end if;
  return result||jsonb_build_object('payment_plan',rows,'plan_terms',canonical,'pricing',quote,
    'sale_price',net_amount,'down_payment',down_amount,'balloon_total',coalesce((result->>'balloon_total')::numeric,balloons),
    'construction_total',construction_net,'effective_policy',to_jsonb(effective));
end $function$;
revoke all on function private.build_commercial_proposal_plan(public.crm_negotiation_parameters,jsonb) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.crm_prepare_proposal()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  policy public.crm_negotiation_parameters%rowtype;
  unit_row public.crm_inventory_units%rowtype;
  campaign public.crm_campaigns%rowtype;
  lead_campaign_id uuid;
  lead_organization_id uuid;
  lead_project_id uuid;
  down_pct numeric := 0;
  original_policy public.crm_negotiation_parameters;
  calculated jsonb; terms jsonb; first_monthly date;
begin
  select * into unit_row
  from public.crm_inventory_units
  where id = new.unit_id;

  if unit_row.id is null then
    raise exception 'Unidade comercial não encontrada';
  end if;

  if unit_row.organization_id <> new.organization_id
     or unit_row.project_id <> new.project_id then
    raise exception 'A unidade não pertence à organização e ao empreendimento da proposta';
  end if;

  if (tg_op = 'INSERT' or new.unit_id is distinct from old.unit_id)
     and unit_row.status in ('vendido', 'indisponivel') then
    raise exception 'A unidade não está disponível para proposta';
  end if;

  if tg_op = 'UPDATE' and old.submitted_at is not null and (
    new.organization_id is distinct from old.organization_id
    or new.project_id is distinct from old.project_id
    or new.unit_id is distinct from old.unit_id
    or new.crm_record_id is distinct from old.crm_record_id
    or new.campaign_id is distinct from old.campaign_id
    or new.negotiation_policy_id is distinct from old.negotiation_policy_id
    or new.policy_snapshot is distinct from old.policy_snapshot
    or new.commercial_plan is distinct from old.commercial_plan
    or new.plan_terms is distinct from old.plan_terms
    or new.list_price is distinct from old.list_price
    or new.sale_price is distinct from old.sale_price
    or new.down_payment is distinct from old.down_payment
    or new.financed_amount is distinct from old.financed_amount
    or new.down_payment_installments_count is distinct from old.down_payment_installments_count
    or new.down_payment_first_due_date is distinct from old.down_payment_first_due_date
    or new.installments_count is distinct from old.installments_count
    or new.monthly_interest_rate is distinct from old.monthly_interest_rate
    or new.amortization_method is distinct from old.amortization_method
    or new.grace_months is distinct from old.grace_months
    or new.balloon_total is distinct from old.balloon_total
    or new.payment_plan is distinct from old.payment_plan
  ) then
    raise exception 'As condições e a política de uma proposta submetida são imutáveis; cancele e emita uma nova proposta';
  end if;

  if tg_op = 'UPDATE' and old.submitted_at is not null then
    return new;
  end if;

  if new.proposal_number is null then
    new.proposal_number := 'PROP-' || to_char(now(), 'YYYY') || '-' ||
      lpad(nextval('public.crm_proposal_number_seq')::text, 6, '0');
  end if;

  if new.list_price <= 0 then
    new.list_price := unit_row.list_price;
  end if;
  if new.sale_price <= 0 then
    new.sale_price := greatest(new.list_price - new.discount_amount, 0);
  end if;

  new.discount_amount := greatest(new.list_price - new.sale_price, 0);
  new.discount_pct := case when new.list_price > 0
    then new.discount_amount / new.list_price else 0 end;
  new.financed_amount := greatest(new.sale_price - new.down_payment, 0);
  down_pct := case when new.sale_price > 0
    then new.down_payment / new.sale_price else 0 end;

  if new.crm_record_id is not null then
    select record.organization_id, record.project_id, record.campaign_id
    into lead_organization_id, lead_project_id, lead_campaign_id
    from public.crm_records record
    where record.id = new.crm_record_id;

    if lead_organization_id is null
       or lead_organization_id <> new.organization_id
       or (lead_project_id is not null and lead_project_id <> new.project_id) then
      raise exception 'O lead não pertence à organização e ao empreendimento da proposta';
    end if;

    if new.campaign_id is null then
      new.campaign_id := lead_campaign_id;
    end if;
  end if;

  if new.campaign_id is not null then
    select * into campaign
    from public.crm_campaigns
    where id = new.campaign_id
      and organization_id = new.organization_id;

    if campaign.id is null
       or (campaign.project_id is not null and campaign.project_id <> new.project_id) then
      raise exception 'A campanha comercial não pertence ao empreendimento da proposta';
    end if;
  end if;

  if campaign.negotiation_policy_id is not null then
    if new.negotiation_policy_id is not null
       and new.negotiation_policy_id <> campaign.negotiation_policy_id then
      raise exception 'A proposta deve utilizar a política comercial vinculada à campanha';
    end if;

    select * into policy
    from public.crm_negotiation_parameters
    where id = campaign.negotiation_policy_id
      and organization_id = new.organization_id
      and project_id = new.project_id
      and active
      and (valid_from is null or valid_from <= current_date)
      and (valid_until is null or valid_until >= current_date);

    if policy.id is null then
      raise exception 'A política comercial vinculada à campanha não está vigente';
    end if;
  elsif new.negotiation_policy_id is not null then
    select * into policy
    from public.crm_negotiation_parameters
    where id = new.negotiation_policy_id
      and organization_id = new.organization_id
      and project_id = new.project_id
      and active
      and (valid_from is null or valid_from <= current_date)
      and (valid_until is null or valid_until >= current_date);

    if policy.id is null then
      raise exception 'A política comercial informada não está vigente para o empreendimento';
    end if;
  else
    select * into policy
    from public.crm_negotiation_parameters
    where project_id = new.project_id
      and organization_id = new.organization_id
      and active
      and (valid_from is null or valid_from <= current_date)
      and (valid_until is null or valid_until >= current_date)
    order by is_default desc, created_at desc
    limit 1;
  end if;

  if policy.id is not null then
    original_policy:=policy;
    if new.status='submetida' then
      -- Legacy clients do not send plan_terms. Infer their first monthly date from
      -- the schedule, then recompute every amount using the server's policy.
      select min((row->>'due_date')::date) into first_monthly
      from jsonb_array_elements(case when jsonb_typeof(new.payment_plan)='array' then new.payment_plan else '[]'::jsonb end) row
      where row->>'installment_type'='mensal';
      terms:=coalesce(new.plan_terms,'{}'::jsonb)||jsonb_build_object(
        'commercial_plan',new.commercial_plan,'sale_price',new.sale_price,
        'down_payment',new.down_payment,'down_count',new.down_payment_installments_count,
        'down_due',coalesce(new.down_payment_first_due_date,(new.plan_terms->>'down_due')::date),
        'first_due',coalesce((new.plan_terms->>'first_due')::date,(first_monthly-make_interval(months=>case when new.commercial_plan='investidor' then 0 else policy.grace_months end))::date),
        'months',new.installments_count,'monthly_rate',new.monthly_interest_rate,
        'amortization_method',new.amortization_method,'balloon_total',new.balloon_total,
        'balloon_count',coalesce((new.plan_terms->>'balloon_count')::integer,
          (select count(*)::integer from jsonb_array_elements(case when jsonb_typeof(new.payment_plan)='array' then new.payment_plan else '[]'::jsonb end) row where row->>'installment_type'='balao')),
        'conditions',new.conditions_text);
      calculated:=private.build_commercial_proposal_plan(policy,terms);
      new.payment_plan:=calculated->'payment_plan';
      new.plan_terms:=calculated->'plan_terms';
      new.monthly_interest_rate:=(calculated->>'monthly_rate')::numeric;
      new.grace_months:=(calculated->>'grace_months')::integer;
      if calculated->'plan_terms'->'pricing'->'calculation_version'='2'::jsonb then
        new.list_price:=unit_row.list_price;
        new.sale_price:=(calculated->>'sale_price')::numeric;
        new.down_payment:=(calculated->>'down_payment')::numeric;
        new.discount_amount:=greatest(new.list_price-new.sale_price,0);
        new.discount_pct:=case when new.list_price>0 then new.discount_amount/new.list_price else 0 end;
        new.financed_amount:=greatest(new.sale_price-new.down_payment,0);
        new.balloon_total:=(calculated->>'balloon_total')::numeric;
        new.indexer:=calculated->'effective_policy'->>'indexer';
        down_pct:=case when new.sale_price>0 then new.down_payment/new.sale_price else 0 end;
        if calculated->'pricing'->'entry_discount_version'='1'::jsonb then
          down_pct:=(calculated->'pricing'->>'entry_base_pct')::numeric;
        end if;
      end if;
      if new.commercial_plan in ('safra','a_vista') then
        new.down_payment_installments_count:=(calculated->>'down_count')::integer;
        new.balloon_total:=(calculated->>'balloon_total')::numeric;
      end if;
      if new.commercial_plan='investidor' then
        new.financed_amount:=(calculated->>'principal')::numeric;
      end if;
      policy:=private.proposal_effective_policy(policy,new.commercial_plan);
    end if;
    if new.status='submetida' and jsonb_typeof(policy.parameters->'interest_rate_tiers')='array' and new.installments_count>0 then
      if new.monthly_interest_rate is distinct from private.commercial_monthly_rate(policy,new.installments_count) then
        raise exception 'Taxa incompatível com o prazo e a política vigente. Recalcule a proposta.';
      end if;
    end if;
    new.negotiation_policy_id := policy.id;
    if tg_op = 'INSERT' or coalesce(new.policy_snapshot, '{}'::jsonb) = '{}'::jsonb
       or (new.status='submetida' and new.plan_terms->'pricing'->'calculation_version'='2'::jsonb) then
      new.policy_snapshot := (to_jsonb(original_policy) - 'created_by' - 'updated_by')
        ||jsonb_build_object('selected_plan',new.commercial_plan,
          'selected_plan_configuration',original_policy.parameters->'proposal_plans'->new.commercial_plan,
          'plan_terms',new.plan_terms)
        ||case when new.plan_terms ? 'pricing' then jsonb_build_object('calculation_version',new.plan_terms->'pricing'->'calculation_version','pricing',new.plan_terms->'pricing') else '{}'::jsonb end;
    end if;
    if new.valid_until is null then
      new.valid_until := now() + (policy.proposal_validity_days || ' days')::interval;
    end if;
    new.requires_approval :=
      new.discount_pct > policy.admin_approval_discount_pct
      or new.discount_pct > policy.max_discount_pct
      or down_pct < policy.min_down_payment_pct
      or new.installments_count > policy.max_installments
      or (
        policy.min_installment > 0
        and new.installments_count > 0
        and new.financed_amount / new.installments_count < policy.min_installment
      )
      or (
        policy.require_admin_below_min_price
        and unit_row.minimum_price is not null
        and new.sale_price < unit_row.minimum_price
      );
  elsif new.status = 'submetida' then
    raise exception 'Nenhuma política comercial vigente foi definida para o empreendimento';
  elsif new.valid_until is null then
    new.valid_until := now() + interval '5 days';
  end if;

  if new.status = 'submetida' then
    new.submitted_at := coalesce(new.submitted_at, now());
    new.approval_status := case when new.requires_approval
      then 'pendente' else 'aprovada' end;
  end if;

  return new;
end;
$function$
;

