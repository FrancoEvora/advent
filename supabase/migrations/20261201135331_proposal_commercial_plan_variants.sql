-- Commercial modalities share the campaign's existing policy and approval rules.
-- Historical proposal schedules and policy snapshots remain immutable.
alter table public.crm_proposals
  add column if not exists commercial_plan text not null default 'flex',
  add column if not exists plan_terms jsonb not null default '{}'::jsonb;

alter table public.crm_proposals
  add constraint crm_proposals_commercial_plan_check
    check (commercial_plan in ('flex','safra','investidor')),
  add constraint crm_proposals_plan_terms_check
    check (jsonb_typeof(plan_terms)='object' and pg_column_size(plan_terms)<=16384);

-- A variant cannot change the policy identity or the lead's campaign binding.
create or replace function private.proposal_effective_policy(
  policy public.crm_negotiation_parameters, commercial_plan text
) returns public.crm_negotiation_parameters
language plpgsql immutable set search_path=''
as $function$
declare config jsonb; allowed_max integer;
begin
  if commercial_plan is null or commercial_plan not in ('flex','safra','investidor') then
    raise exception 'Modalidade comercial inválida.';
  end if;
  config:=policy.parameters->'proposal_plans'->commercial_plan;
  if commercial_plan<>'flex' and (config is null or config->'enabled' is distinct from 'true'::jsonb)
     or config is not null and config->'enabled' is distinct from 'true'::jsonb then
    raise exception 'Esta modalidade não está habilitada na política comercial vigente.';
  end if;
  if commercial_plan='investidor' then
    if jsonb_typeof(config->'allowed_terms') is distinct from 'array'
       or jsonb_typeof(config->'interest_rate_tiers') is distinct from 'array'
       or not (config ?& array['down_payment_pct','construction_pct','max_down_payment_installments',
         'max_construction_installments','construction_balloon_count','construction_balloon_amount',
         'construction_balloon_frequency_months'])
       or config->>'down_payment_pct' is null or config->>'construction_pct' is null
       or config->>'max_down_payment_installments' is null or config->>'max_construction_installments' is null
       or config->>'construction_balloon_count' is null or config->>'construction_balloon_amount' is null
       or config->>'construction_balloon_frequency_months' is null
       or (config->>'down_payment_pct')::numeric<=0 or (config->>'down_payment_pct')::numeric>1
       or (config->>'construction_pct')::numeric<=0 or (config->>'construction_pct')::numeric>1
       or (config->>'down_payment_pct')::numeric+(config->>'construction_pct')::numeric>=1
       or (config->>'max_down_payment_installments')::integer not between 1 and 36
       or (config->>'max_construction_installments')::integer not between 1 and 360
       or (config->>'construction_balloon_count')::integer not between 0 and 30
       or (config->>'construction_balloon_frequency_months')::integer not between 1 and 360
       or (config->>'construction_balloon_amount')::numeric not between 0 and 1000000000
       or (config->>'construction_balloon_amount')::numeric::text in ('NaN','Infinity','-Infinity') then
      raise exception 'Configuração do Plano Investidor/Construtor inválida. Solicite revisão à Diretoria.';
    end if;
    select max(value::integer) into allowed_max from jsonb_array_elements_text(config->'allowed_terms');
    if allowed_max is null or allowed_max not between 1 and 360 then
      raise exception 'Prazos do Plano Investidor/Construtor inválidos.';
    end if;
    if exists(select 1 from jsonb_array_elements_text(config->'allowed_terms') term where term::integer not between 1 and 360)
       or exists(select 1 from jsonb_array_elements_text(config->'allowed_terms') term
         where not exists(select 1 from jsonb_array_elements(config->'interest_rate_tiers') tier where (tier->>'max_installments')::integer=term::integer))
       or (config->>'construction_balloon_count')::integer>0 and (
         (config->>'construction_balloon_amount')::numeric<=0
         or (config->>'construction_balloon_count')::integer*(config->>'construction_balloon_frequency_months')::integer>(config->>'max_construction_installments')::integer) then
      raise exception 'Prazos ou balões do Plano Investidor/Construtor inválidos.';
    end if;
    policy.min_down_payment_pct:=(config->>'down_payment_pct')::numeric;
    policy.max_down_payment_installments:=(config->>'max_down_payment_installments')::integer;
    policy.allow_down_payment_installments:=true;
    policy.down_payment_interest_rate:=0;
    policy.down_payment_frequency_days:=30;
    policy.max_installments:=allowed_max;
    policy.grace_months:=0;
    policy.balloon_frequency_months:=(config->>'construction_balloon_frequency_months')::integer;
    policy.balloon_limit_pct:=(config->>'construction_pct')::numeric;
    policy.parameters:=policy.parameters||jsonb_build_object(
      'interest_rate_tiers',config->'interest_rate_tiers',
      'allowed_terms',config->'allowed_terms',
      'annual_balloon_max_count',(config->>'construction_balloon_count')::integer,
      'down_payment_options',jsonb_build_array(jsonb_build_object(
        'installments',policy.max_down_payment_installments,'monthly_interest_rate',0)));
    policy.monthly_interest_rate:=private.commercial_monthly_rate(policy,allowed_max);
  end if;
  return policy;
end $function$;
revoke all on function private.proposal_effective_policy(public.crm_negotiation_parameters,text) from public,anon,authenticated;

-- One authoritative schedule builder for broker RPC and administrative inserts.
-- It receives amounts/dates, but derives all policy rates and construction amounts.
create or replace function private.build_commercial_proposal_plan(
  base_policy public.crm_negotiation_parameters, terms jsonb
) returns jsonb
language plpgsql stable set search_path=''
as $function$
declare
  policy public.crm_negotiation_parameters;
  code text:=coalesce(nullif(terms->>'commercial_plan',''),'flex');
  config jsonb; price numeric; down_amount numeric; down_count integer; months integer;
  rate numeric; entry_rate numeric; balloons numeric; balloon_count integer;
  first_due date; down_due date; earliest_monthly date; last_monthly date;
  first_balloon date; last_balloon date; max_balloons integer;
  construction_amount numeric:=0; construction_count integer:=0;
  construction_first date; construction_last date; construction_monthly numeric:=0;
  principal numeric; monthly numeric; down_each numeric; amount numeric;
  plan jsonb:='[]'::jsonb; canonical jsonb; method text;
  i integer; n integer:=0;
begin
  if jsonb_typeof(terms) is distinct from 'object' then raise exception 'Dados da proposta inválidos.'; end if;
  policy:=private.proposal_effective_policy(base_policy,code);
  config:=base_policy.parameters->'proposal_plans'->code;
  method:=coalesce(terms->>'amortization_method','price');
  if method not in ('price','sacoc') or code='investidor' and method<>'price' then
    raise exception 'Sistema de amortização inválido para esta modalidade.';
  end if;
  price:=(terms->>'sale_price')::numeric;
  down_amount:=(terms->>'down_payment')::numeric;
  down_count:=coalesce((terms->>'down_count')::integer,1);
  months:=(terms->>'months')::integer;
  rate:=private.commercial_monthly_rate(policy,months);
  if terms ? 'monthly_rate' and (terms->>'monthly_rate')::numeric is distinct from rate then
    raise exception 'A taxa mudou ou não corresponde ao prazo. Atualize a tela para recalcular a proposta.';
  end if;
  entry_rate:=private.commercial_entry_rate(policy,down_count);
  balloons:=coalesce((terms->>'balloon_total')::numeric,0);
  balloon_count:=coalesce((terms->>'balloon_count')::integer,0);
  down_due:=(terms->>'down_due')::date;
  earliest_monthly:=((case when policy.down_payment_frequency_days=30
    then (down_due+make_interval(months=>down_count-1))::date
    else down_due+(down_count-1)*greatest(policy.down_payment_frequency_days,1) end)+interval '1 month')::date;
  first_due:=coalesce((terms->>'first_due')::date,earliest_monthly);
  if price is null or price<=0 or price>1000000000 or price::text in ('NaN','Infinity','-Infinity')
     or down_amount is null or down_amount<0 or down_amount>price or down_amount::text in ('NaN','Infinity','-Infinity')
     or down_count not between 1 and 36 or months is null or months not between 1 and 360
     or balloons<0 or balloons>price-down_amount or balloons::text in ('NaN','Infinity','-Infinity')
     or balloon_count not between 0 and 30 or (balloons>0 and balloon_count=0) or (balloons=0 and balloon_count<>0)
     or first_due is null or down_due is null
     or not isfinite(first_due) or not isfinite(down_due)
     or first_due<(now() at time zone 'America/Sao_Paulo')::date
     or down_due<(now() at time zone 'America/Sao_Paulo')::date
     or length(coalesce(terms->>'conditions',''))>4000 then
    raise exception 'Revise valores, datas e parcelamento da proposta.';
  end if;
  price:=round(price,2); down_amount:=round(down_amount,2); balloons:=round(balloons,2);
  if down_count>greatest(1,policy.max_down_payment_installments)
     or down_count>1 and not policy.allow_down_payment_installments then
    raise exception 'Parcelamento da entrada fora da política comercial.';
  end if;
  if down_amount<round(price*policy.min_down_payment_pct,2) then
    raise exception 'Entrada inferior ao percentual mínimo da política comercial.';
  end if;
  if code='investidor' then
    if down_amount<>round(price*(config->>'down_payment_pct')::numeric,2) then
      raise exception 'O Plano Investidor/Construtor utiliza a entrada percentual definida pela Diretoria.';
    end if;
    if not exists(select 1 from jsonb_array_elements_text(config->'allowed_terms') value where value::integer=months) then
      raise exception 'Prazo não habilitado no Plano Investidor/Construtor.';
    end if;
    construction_amount:=round(price*(config->>'construction_pct')::numeric,2);
    construction_count:=coalesce((terms->>'construction_count')::integer,(config->>'max_construction_installments')::integer);
    construction_first:=(terms->>'construction_first_due')::date;
    if construction_amount is null or construction_amount<=0 or construction_amount>price-down_amount
       or construction_count is null or construction_count not between 1 and (config->>'max_construction_installments')::integer
       or construction_first is null or not isfinite(construction_first) or construction_first<down_due then
      raise exception 'Revise o parcelamento e o primeiro vencimento da etapa de obras.';
    end if;
    construction_last:=(construction_first+make_interval(months=>construction_count-1))::date;
    earliest_monthly:=greatest(earliest_monthly,(construction_last+interval '1 month')::date);
    if balloon_count>0 then
      if construction_count<>(config->>'max_construction_installments')::integer
         or balloon_count<>(config->>'construction_balloon_count')::integer
         or balloons<>round((config->>'construction_balloon_count')::integer*(config->>'construction_balloon_amount')::numeric,2)
         or balloons>construction_amount then
        raise exception 'Balões da obra fora da quantidade, valor ou prazo definidos para o plano.';
      end if;
      first_balloon:=(construction_first+make_interval(months=>(config->>'construction_balloon_frequency_months')::integer-1))::date;
      last_balloon:=(construction_first+make_interval(months=>balloon_count*(config->>'construction_balloon_frequency_months')::integer-1))::date;
      if first_balloon<construction_first or last_balloon>construction_last then
        raise exception 'Os balões devem vencer dentro da etapa de obras.';
      end if;
      if terms->>'first_balloon_due' is not null and (terms->>'first_balloon_due')::date<>first_balloon then
        raise exception 'O primeiro balão da obra deve seguir o calendário do plano.';
      end if;
    end if;
    construction_monthly:=construction_amount-balloons;
    principal:=price-down_amount-construction_amount;
  else
    max_balloons:=least(30,coalesce((policy.parameters->>'annual_balloon_max_count')::integer,4));
    last_monthly:=(first_due+make_interval(months=>months-1+policy.grace_months))::date;
    if code='safra' and balloon_count>0 then
      first_balloon:=(terms->>'first_balloon_due')::date;
      if first_balloon is null or not isfinite(first_balloon) or first_balloon<(first_due+make_interval(months=>policy.grace_months))::date
         or first_balloon>last_monthly then
        raise exception 'O primeiro vencimento de safra deve estar dentro do período das parcelas mensais.';
      end if;
      last_balloon:=(first_balloon+make_interval(months=>(balloon_count-1)*greatest(policy.balloon_frequency_months,1)))::date;
      if last_balloon>last_monthly then raise exception 'O último balão de safra ultrapassa o prazo da proposta.'; end if;
    else
      max_balloons:=least(max_balloons,months/greatest(policy.balloon_frequency_months,1));
      if balloon_count>0 then first_balloon:=(first_due+make_interval(months=>greatest(policy.balloon_frequency_months,1)-1+policy.grace_months))::date; end if;
    end if;
    if balloon_count>max_balloons or balloons>round(price*coalesce(policy.balloon_limit_pct,0),2) then
      raise exception 'Balões acima do limite de valor ou quantidade da política comercial.';
    end if;
    principal:=price-down_amount-balloons;
  end if;
  if first_due<earliest_monthly then
    raise exception 'O saldo mensal deve começar no mês seguinte à última entrada e, no plano Investidor/Construtor, à última parcela de obras.';
  end if;
  monthly:=case when rate=0 then principal/months else principal*rate/(1-power(1+rate,-months)) end;
  down_each:=case when entry_rate>0 then down_amount*entry_rate/(1-power(1+entry_rate,-down_count)) else down_amount/down_count end;
  if down_amount>0 then for i in 0..down_count-1 loop
    amount:=case when entry_rate=0 then round(down_amount*(i+1)/down_count,2)-round(down_amount*i/down_count,2) else round(down_each,2) end;
    n:=n+1; plan:=plan||jsonb_build_array(jsonb_build_object('installment_number',n,'installment_type','entrada','due_date',
      case when policy.down_payment_frequency_days=30 then (down_due+make_interval(months=>i))::date else down_due+i*greatest(policy.down_payment_frequency_days,1) end,'amount',amount)||case when code<>'flex' then jsonb_build_object('phase','entrada') else '{}'::jsonb end);
  end loop; end if;
  if code='investidor' then for i in 0..construction_count-1 loop
    amount:=round(construction_monthly*(i+1)/construction_count,2)-round(construction_monthly*i/construction_count,2);
    n:=n+1; plan:=plan||jsonb_build_array(jsonb_build_object('installment_number',n,'installment_type','reforco','phase','obras',
      'due_date',(construction_first+make_interval(months=>i))::date,'amount',amount));
  end loop; end if;
  if principal>0 then for i in 0..months-1 loop
    amount:=case when rate=0 then round(principal*(i+1)/months,2)-round(principal*i/months,2)
      when method='sacoc' then round((principal/months)*power(1+rate,i+1),2) else round(monthly,2) end;
    if amount>1000000000000 or amount<0 then raise exception 'O parcelamento gera valores fora do limite de cálculo. Revise taxa e prazo.'; end if;
    n:=n+1; plan:=plan||jsonb_build_array(jsonb_build_object('installment_number',n,'installment_type','mensal',
      'due_date',(first_due+make_interval(months=>i+policy.grace_months))::date,'amount',amount)
      ||case when code<>'flex' then jsonb_build_object('phase','saldo') else '{}'::jsonb end);
  end loop; end if;
  if balloon_count>0 then for i in 1..balloon_count loop
    n:=n+1; plan:=plan||jsonb_build_array(jsonb_build_object('installment_number',n,'installment_type','balao','due_date',
      case when code='investidor' then (construction_first+make_interval(months=>i*(config->>'construction_balloon_frequency_months')::integer-1))::date
        when code='safra' then (first_balloon+make_interval(months=>(i-1)*greatest(policy.balloon_frequency_months,1)))::date
        else (first_due+make_interval(months=>i*greatest(policy.balloon_frequency_months,1)-1+policy.grace_months))::date end,
      'amount',round(balloons*i/balloon_count,2)-round(balloons*(i-1)/balloon_count,2))
      ||case when code='investidor' then jsonb_build_object('phase','obras') when code='safra' then jsonb_build_object('phase','safra') else '{}'::jsonb end);
  end loop; end if;
  canonical:=jsonb_build_object('down_due',down_due,'first_due',first_due,'balloon_count',balloon_count,
    'first_balloon_due',first_balloon,'construction_total',construction_amount,
    'construction_count',construction_count,'construction_first_due',construction_first);
  return jsonb_build_object('commercial_plan',code,'payment_plan',plan,'plan_terms',canonical,
    'monthly_rate',rate,'down_rate',entry_rate,'grace_months',policy.grace_months,
    'principal',principal,'construction_total',construction_amount,'effective_policy',to_jsonb(policy));
end $function$;
revoke all on function private.build_commercial_proposal_plan(public.crm_negotiation_parameters,jsonb) from public,anon,authenticated;


CREATE OR REPLACE FUNCTION public.submit_broker_proposal(p_record_id uuid, p_unit_id uuid, p_terms jsonb, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 lead public.crm_records; unit_row public.crm_inventory_units; policy public.crm_negotiation_parameters; proposal public.crm_proposals;
 calculated jsonb; code text;
 policy_id uuid; price numeric; down_amount numeric; down_count integer; months integer; rate numeric; balloons numeric; balloon_count integer;
 first_due date; down_due date; principal numeric; monthly numeric; down_each numeric; plan jsonb:='[]'; i integer; n integer:=0; expiry timestamptz; method text; amount numeric; entry_rate numeric; max_balloons integer; earliest_monthly date;
begin
 lead:=private.require_broker_record(p_record_id,true);
 if p_request_id is null or jsonb_typeof(p_terms) is distinct from 'object' then raise exception 'Dados da proposta inválidos.'; end if;
 -- Lock serializes concurrent reservations, then re-check availability and idempotency.
 select * into unit_row from public.crm_inventory_units where id=p_unit_id and organization_id=lead.organization_id for update;
 select * into proposal from public.crm_proposals where id=p_request_id;
 if proposal.id is not null then
  if proposal.created_by=auth.uid() and proposal.crm_record_id=lead.id and proposal.unit_id=p_unit_id then return jsonb_build_object('id',proposal.id,'number',proposal.proposal_number); end if;
  raise exception 'Identificador da solicitação indisponível.' using errcode='42501';
 end if;
 if unit_row.id is null or not unit_row.active or unit_row.status<>'disponivel'
  or exists(select 1 from public.crm_contracts where unit_id=p_unit_id and status<>'cancelado')
  or exists(select 1 from public.crm_unit_reservations where unit_id=p_unit_id and status='ativa') then
  raise exception 'Este lote não está mais disponível. Atualize o mapa.';
 end if;
 if lead.project_id is not null and lead.project_id<>unit_row.project_id then raise exception 'Escolha um lote do empreendimento deste atendimento.'; end if;
 select negotiation_policy_id into policy_id from public.crm_campaigns where id=lead.campaign_id and organization_id=lead.organization_id;
 if p_terms->>'policy_id' is not null then
  if policy_id is not null and policy_id<>(p_terms->>'policy_id')::uuid then
   raise exception 'A proposta deve utilizar a política comercial vinculada à campanha';
  end if;
  policy_id:=(p_terms->>'policy_id')::uuid;
 end if;
 select * into policy from public.crm_negotiation_parameters where organization_id=lead.organization_id and project_id=unit_row.project_id and active and (valid_from is null or valid_from<=current_date) and (valid_until is null or valid_until>=current_date) and (policy_id is null or id=policy_id) order by is_default desc,created_at desc limit 1;
 if policy.id is null then raise exception 'Solicite à diretoria uma política comercial vigente para este empreendimento.'; end if;
 calculated:=private.build_commercial_proposal_plan(policy,p_terms);
 code:=calculated->>'commercial_plan';
 method:=coalesce(p_terms->>'amortization_method','price');
 price:=round((p_terms->>'sale_price')::numeric,2);
 down_amount:=round((p_terms->>'down_payment')::numeric,2);
 down_count:=coalesce((p_terms->>'down_count')::integer,1);
 down_due:=(calculated->'plan_terms'->>'down_due')::date;
 months:=(p_terms->>'months')::integer;
 rate:=(calculated->>'monthly_rate')::numeric;
 balloons:=round(coalesce((p_terms->>'balloon_total')::numeric,0),2);
 plan:=calculated->'payment_plan';
 insert into public.crm_proposals(id,organization_id,project_id,unit_id,crm_record_id,contact_id,customer_name,customer_document,customer_email,customer_phone,status,approval_status,requires_approval,list_price,sale_price,down_payment,down_payment_installments_count,down_payment_first_due_date,installments_count,monthly_interest_rate,indexer,grace_months,balloon_total,payment_plan,conditions_text,negotiation_policy_id,created_by,amortization_method,commercial_plan,plan_terms)
 values(p_request_id,lead.organization_id,unit_row.project_id,unit_row.id,lead.id,lead.contact_id,lead.person_name,lead.cpf_cnpj,lead.email,lead.phone,'submetida','pendente',true,unit_row.list_price,price,down_amount,down_count,down_due,months,rate,policy.indexer,(calculated->>'grace_months')::integer,balloons,plan,nullif(trim(p_terms->>'conditions'),''),policy.id,auth.uid(),method,code,calculated->'plan_terms') returning * into proposal;
 insert into public.crm_proposal_installments(organization_id,proposal_id,installment_number,installment_type,due_date,amount)
 select lead.organization_id,proposal.id,(x->>'installment_number')::int,x->>'installment_type',(x->>'due_date')::date,(x->>'amount')::numeric from jsonb_array_elements(plan) x;
 insert into public.crm_proposal_approvals(organization_id,proposal_id,requested_by,status,reason,snapshot)
 values(lead.organization_id,proposal.id,auth.uid(),'pendente','Proposta encaminhada pelo corretor para decisão da Diretoria.',jsonb_build_object('unit',unit_row.unit_code,'sale_price',price,'down_payment',down_amount,'installments',months,'amortization_method',method,'commercial_plan',code,'plan_terms',calculated->'plan_terms'));
 expiry:=now()+make_interval(hours=>greatest(coalesce(policy.reservation_validity_hours,24),1));
 update public.crm_unit_reservations set expires_at=expiry,metadata=metadata||jsonb_build_object('origin','broker_workspace') where proposal_id=proposal.id and status='ativa';
 insert into public.audit_logs(organization_id,user_id,action,entity,entity_id,new_data)
 values(lead.organization_id,auth.uid(),'broker_proposal_submitted','crm_proposals',proposal.id::text,jsonb_build_object('crm_record_id',lead.id,'unit_id',unit_row.id,'approval_status','pendente','reserved_until',expiry,'commercial_plan',code));
 return jsonb_build_object('id',proposal.id,'number',proposal.proposal_number,'reserved_until',expiry,'commercial_plan',code);
end $function$;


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
    if tg_op = 'INSERT' or coalesce(new.policy_snapshot, '{}'::jsonb) = '{}'::jsonb then
      new.policy_snapshot := (to_jsonb(original_policy) - 'created_by' - 'updated_by')
        ||jsonb_build_object('selected_plan',new.commercial_plan,
          'selected_plan_configuration',original_policy.parameters->'proposal_plans'->new.commercial_plan,
          'plan_terms',new.plan_terms);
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
$function$;


CREATE OR REPLACE FUNCTION public.get_broker_commercial_context(p_organization_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if not exists(select 1 from public.organization_members where organization_id=p_organization_id and user_id=auth.uid() and role='corretor' and active) then
  raise exception 'Acesso restrito ao corretor ativo.' using errcode='42501';
 end if;
 return jsonb_build_object(
  'pipelines',(select coalesce(jsonb_agg(to_jsonb(p)),'[]') from public.crm_pipelines p where p.organization_id=p_organization_id and p.active),
  'stages',(select coalesce(jsonb_agg(to_jsonb(s) order by s.position),'[]') from public.crm_stages s where s.organization_id=p_organization_id and s.active),
  'responsibles',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'full_name',p.full_name)),'[]') from public.profiles p where exists(select 1 from public.crm_records r where r.organization_id=p_organization_id and private.broker_can_read_record(r.organization_id,r.id) and p.id in (r.broker_user_id,r.sdr_user_id,r.owner_user_id))),
  'policies',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'project_id',p.project_id,'name',p.name,'is_default',p.is_default,'min_down_payment_pct',p.min_down_payment_pct,'max_installments',p.max_installments,'monthly_interest_rate',p.monthly_interest_rate,'indexer',p.indexer,'grace_months',p.grace_months,'balloon_frequency_months',p.balloon_frequency_months,'reservation_validity_hours',p.reservation_validity_hours,'proposal_validity_days',p.proposal_validity_days,'max_down_payment_installments',p.max_down_payment_installments,'down_payment_frequency_days',p.down_payment_frequency_days,'down_payment_interest_rate',p.down_payment_interest_rate,'balloon_limit_pct',p.balloon_limit_pct,'allow_down_payment_installments',p.allow_down_payment_installments,'parameters',jsonb_build_object('interest_rate_tiers',p.parameters->'interest_rate_tiers','down_payment_options',p.parameters->'down_payment_options','annual_balloon_max_count',coalesce(p.parameters->'annual_balloon_max_count','4'::jsonb),'proposal_plans',p.parameters->'proposal_plans')) order by p.is_default desc,p.created_at desc),'[]') from public.crm_negotiation_parameters p where p.organization_id=p_organization_id and p.active and (p.valid_from is null or p.valid_from<=current_date) and (p.valid_until is null or p.valid_until>=current_date)),
  'lead_policies',(select coalesce(jsonb_agg(jsonb_build_object('record_id',r.id,'policy_id',c.negotiation_policy_id)),'[]') from public.crm_records r join public.crm_campaigns c on c.id=r.campaign_id and c.organization_id=r.organization_id where r.organization_id=p_organization_id and private.broker_can_read_record(r.organization_id,r.id) and c.negotiation_policy_id is not null),
  'proposals',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'crm_record_id',p.crm_record_id,'project_id',p.project_id,'unit_code',u.unit_code,'proposal_number',p.proposal_number,'status',p.status,'approval_status',p.approval_status,'sale_price',p.sale_price,'down_payment',p.down_payment,'installments_count',p.installments_count,'monthly_interest_rate',p.monthly_interest_rate,'indexer',p.indexer,'balloon_total',p.balloon_total,'conditions_text',p.conditions_text,'commercial_plan',p.commercial_plan,'plan_terms',p.plan_terms,'created_at',p.created_at,'rejection_reason',p.rejection_reason,'reservation_status',r.status,'reserved_until',r.expires_at) order by p.created_at desc),'[]') from public.crm_proposals p join public.crm_inventory_units u on u.id=p.unit_id and u.organization_id=p.organization_id left join public.crm_unit_reservations r on r.id=p.reservation_id and r.organization_id=p.organization_id where p.organization_id=p_organization_id and p.created_by=auth.uid() and private.broker_can_read_record(p.organization_id,p.crm_record_id))
 );
end $function$;


CREATE OR REPLACE FUNCTION public.get_broker_proposal_document(p_proposal_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare proposal public.crm_proposals;
begin
 select * into proposal from public.crm_proposals where id=p_proposal_id and created_by=auth.uid();
 if proposal.id is null then raise exception 'Proposta indisponível.' using errcode='42501'; end if;
 perform private.require_broker_record(proposal.crm_record_id,false);
 return jsonb_build_object(
  'proposal_number',proposal.proposal_number,'customer_name',proposal.customer_name,
  'project_name',(select name from public.projects where id=proposal.project_id),
  'unit_code',(select unit_code from public.crm_inventory_units where id=proposal.unit_id),
  'area',(select area from public.crm_inventory_units where id=proposal.unit_id),
  'sale_price',proposal.sale_price,'down_payment',proposal.down_payment,'balloon_total',proposal.balloon_total,
  'monthly_interest_rate',proposal.monthly_interest_rate,'indexer',proposal.indexer,
  'amortization_method',proposal.amortization_method,'payment_plan',proposal.payment_plan,
  'conditions_text',proposal.conditions_text,'commercial_plan',proposal.commercial_plan,'plan_terms',proposal.plan_terms
 );
end $function$;

revoke all on function public.submit_broker_proposal(uuid,uuid,jsonb,uuid) from public,anon;
grant execute on function public.submit_broker_proposal(uuid,uuid,jsonb,uuid) to authenticated;
revoke all on function public.get_broker_commercial_context(uuid) from public,anon;
grant execute on function public.get_broker_commercial_context(uuid) to authenticated;
revoke all on function public.get_broker_proposal_document(uuid) from public,anon;
grant execute on function public.get_broker_proposal_document(uuid) to authenticated;

-- Enable only the already-approved Solaris modalities; preserve every base term,
-- campaign link, inventory price and previously issued proposal.
with eligible as (
  select p.id,p.parameters as old_parameters
  from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort'
    and p.name='Política comercial Solaris — 2026.11' and p.active
    and not (coalesce(p.parameters,'{}'::jsonb) ? 'proposal_plans')
  for update of p
), updated as (
  update public.crm_negotiation_parameters p
  set parameters=coalesce(p.parameters,'{}'::jsonb)||jsonb_build_object('proposal_plans',
    '{"flex":{"enabled":true},"safra":{"enabled":true},"investidor":{"enabled":true,"down_payment_pct":0.1,"max_down_payment_installments":6,"construction_pct":0.2,"max_construction_installments":24,"allowed_terms":[120,180],"interest_rate_tiers":[{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.0075}],"construction_balloon_count":4,"construction_balloon_amount":9600,"construction_balloon_frequency_months":6}}'::jsonb)
  from eligible where p.id=eligible.id
  returning p.id,p.organization_id,eligible.old_parameters,p.parameters
)
insert into public.audit_logs(organization_id,user_id,action,entity,entity_id,old_data,new_data)
select organization_id,auth.uid(),'proposal_plan_variants_enabled','crm_negotiation_parameters',id::text,
  jsonb_build_object('parameters',old_parameters),jsonb_build_object('parameters',parameters)
from updated;
notify pgrst,'reload schema';
