-- Commercial calculation v2: negotiated base, one automatic plan discount,
-- canonical schedules and immutable saved pricing. Existing proposals are not rewritten.

alter table public.crm_proposals drop constraint crm_proposals_commercial_plan_check;
alter table public.crm_proposals add constraint crm_proposals_commercial_plan_check
  check (commercial_plan in ('flex','safra','investidor','a_vista'));

-- Keep the established v1 calendar and financing implementation for legacy
-- policies. Version 2 reuses it only with canonical base/net values below.
CREATE OR REPLACE FUNCTION private.build_commercial_proposal_plan_v1(base_policy crm_negotiation_parameters, terms jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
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
  i integer; n integer:=0; last_entry date; earliest_balloon date;
begin
  if jsonb_typeof(terms) is distinct from 'object' then raise exception 'Dados da proposta inválidos.'; end if;
  policy:=private.proposal_effective_policy(base_policy,code);
  config:=base_policy.parameters->'proposal_plans'->code;
  method:=coalesce(terms->>'amortization_method','price');
  if method not in ('price','sacoc') or code<>'flex' and method<>'price' then
    raise exception 'Sistema de amortização inválido para esta modalidade.';
  end if;
  -- Safra has no monthly series: entry plus the entire balance in annual balloons.
  if code='safra' then
    price:=(terms->>'sale_price')::numeric;
    down_amount:=(terms->>'down_payment')::numeric;
    months:=(terms->>'months')::integer;
    down_due:=(terms->>'down_due')::date;
    if price is null or price<=0 or price>1000000000 or price::text in ('NaN','Infinity','-Infinity')
       or down_amount is null or down_amount<0 or down_amount>price or down_amount::text in ('NaN','Infinity','-Infinity')
       or months is null or months<>0 or down_due is null or not isfinite(down_due)
       or down_due<(now() at time zone 'America/Sao_Paulo')::date
       or length(coalesce(terms->>'conditions',''))>4000 then
      raise exception 'No Plano Safra, informe a entrada e os balões anuais, sem parcelas mensais.';
    end if;
    if terms ? 'monthly_rate' and (terms->>'monthly_rate')::numeric is distinct from 0 then
      raise exception 'O Plano Safra não possui juros na entrada nem nos balões.';
    end if;
    price:=round(price,2); down_amount:=round(down_amount,2);
    if price<=0 then raise exception 'O valor da proposta deve ser positivo.'; end if;
    down_count:=case when down_amount=0 then 1 else coalesce((terms->>'down_count')::integer,1) end;
    if down_count not between 1 and 36 or down_count>greatest(1,policy.max_down_payment_installments)
       or down_count>1 and not policy.allow_down_payment_installments then
      raise exception 'Parcelamento da entrada fora da política comercial.';
    end if;
    if down_amount<round(price*policy.min_down_payment_pct,2) then
      raise exception 'Entrada inferior ao percentual mínimo da política comercial.';
    end if;
    balloons:=round(price-down_amount,2);
    if terms ? 'balloon_total' and round((terms->>'balloon_total')::numeric,2) is distinct from balloons then
      raise exception 'No Plano Safra, os balões devem corresponder ao saldo integral após a entrada.';
    end if;
    balloon_count:=coalesce((terms->>'balloon_count')::integer,0);
    if balloons>0 and balloon_count not between 1 and 4
       or balloons=0 and balloon_count<>0 then
      raise exception 'O saldo do Plano Safra deve ser dividido em um a quatro balões anuais.';
    end if;
    last_entry:=case when policy.down_payment_frequency_days=30
      then (down_due+make_interval(months=>down_count-1))::date
      else down_due+(down_count-1)*greatest(policy.down_payment_frequency_days,1) end;
    earliest_balloon:=(last_entry+interval '1 month')::date;
    if balloon_count>0 then
      first_balloon:=(terms->>'first_balloon_due')::date;
      if first_balloon is null or not isfinite(first_balloon) or first_balloon<earliest_balloon then
        raise exception 'O primeiro balão de safra deve vencer a partir do mês seguinte à última entrada.';
      end if;
    end if;
    if down_amount>0 then for i in 0..down_count-1 loop
      amount:=round(down_amount*(i+1)/down_count,2)-round(down_amount*i/down_count,2);
      n:=n+1; plan:=plan||jsonb_build_array(jsonb_build_object(
        'installment_number',n,'installment_type','entrada','phase','entrada',
        'due_date',case when policy.down_payment_frequency_days=30
          then (down_due+make_interval(months=>i))::date
          else down_due+i*greatest(policy.down_payment_frequency_days,1) end,'amount',amount));
    end loop; end if;
    if balloon_count>0 then for i in 1..balloon_count loop
      amount:=round(balloons*i/balloon_count,2)-round(balloons*(i-1)/balloon_count,2);
      n:=n+1; plan:=plan||jsonb_build_array(jsonb_build_object(
        'installment_number',n,'installment_type','balao','phase','safra',
        'due_date',(first_balloon+make_interval(months=>(i-1)*12))::date,'amount',amount));
    end loop; end if;
    canonical:=jsonb_build_object('down_due',down_due,'down_count',down_count,'first_due',null,
      'balloon_count',balloon_count,'first_balloon_due',first_balloon,
      'construction_total',0,'construction_count',0,'construction_first_due',null);
    return jsonb_build_object('commercial_plan',code,'payment_plan',plan,'plan_terms',canonical,
      'monthly_rate',0,'down_rate',0,'grace_months',0,'months',0,'down_count',down_count,
      'balloon_total',balloons,'principal',0,'construction_total',0,'effective_policy',to_jsonb(policy));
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
end $function$
;
revoke all on function private.build_commercial_proposal_plan_v1(public.crm_negotiation_parameters,jsonb) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION private.proposal_effective_policy(policy crm_negotiation_parameters, commercial_plan text)
 RETURNS crm_negotiation_parameters
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare config jsonb; allowed_max integer;
begin
  if commercial_plan is null or commercial_plan not in ('flex','safra','investidor','a_vista') then
    raise exception 'Modalidade comercial inválida.';
  end if;
  config:=policy.parameters->'proposal_plans'->commercial_plan;
  if commercial_plan<>'flex' and (config is null or config->'enabled' is distinct from 'true'::jsonb)
     or config is not null and config->'enabled' is distinct from 'true'::jsonb then
    raise exception 'Esta modalidade não está habilitada na política comercial vigente.';
  end if;
  if commercial_plan='a_vista' then
    if policy.parameters->'proposal_calculation_version' is distinct from '2'::jsonb
       or config->>'discount_pct' is null or (config->>'discount_pct')::numeric not between 0 and 1 then
      raise exception 'Configuração de pagamento à vista inválida. Solicite revisão à Diretoria.';
    end if;
    policy.min_down_payment_pct:=1;
    policy.max_down_payment_installments:=1;
    policy.allow_down_payment_installments:=false;
    policy.max_installments:=0;
    policy.monthly_interest_rate:=0;
    policy.down_payment_interest_rate:=0;
    policy.grace_months:=0;
    policy.indexer:=null;
    policy.balloon_limit_pct:=0;
    policy.parameters:=policy.parameters||jsonb_build_object(
      'interest_rate_tiers','[]'::jsonb,'allowed_terms','[]'::jsonb,
      'annual_balloon_max_count',0,
      'down_payment_options',jsonb_build_array(jsonb_build_object('installments',1,'monthly_interest_rate',0)));
    return policy;
  end if;
  if commercial_plan='safra' then
    policy.max_down_payment_installments:=1;
    policy.allow_down_payment_installments:=false;
    policy.max_installments:=0;
    policy.monthly_interest_rate:=0;
    policy.down_payment_interest_rate:=0;
    policy.grace_months:=0;
    policy.balloon_frequency_months:=12;
    policy.balloon_limit_pct:=1;
    policy.parameters:=policy.parameters||jsonb_build_object(
      'interest_rate_tiers','[]'::jsonb,'allowed_terms','[]'::jsonb,
      'annual_balloon_max_count',case when (config->>'max_balloon_count')::integer between 2 and 4 then (config->>'max_balloon_count')::integer else 4 end,
      'down_payment_options',jsonb_build_array(jsonb_build_object(
        'installments',greatest(1,policy.max_down_payment_installments),'monthly_interest_rate',0)));
    return policy;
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
end $function$
;

-- The negotiated base is an input. Rates and discounts are always read from the
-- policy and recomputed; no amount from the client quote is copied as authority.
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
  net_amount:=round(base_amount-discount_amount,2);
  if net_amount<=0 then raise exception 'O desconto do plano deve preservar um valor líquido positivo.'; end if;
  return jsonb_build_object('calculation_version',2,'commercial_plan',code,
    'base_amount',base_amount,'discount_rate',discount_rate,'discount_amount',discount_amount,'net_amount',net_amount,
    'construction_base_amount',construction_base,'construction_discount_rate',construction_rate,
    'construction_discount_amount',construction_discount,'construction_net_amount',round(construction_base-construction_discount,2),
    'balloon_interest_mode',interest_mode);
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
  down_due date; method text;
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
  -- Investor entry and final principal continue to use the pre-discount base.
  -- Only the works rows are reduced after the established schedule is built.
  schedule_terms:=terms||jsonb_build_object('sale_price',case when code='investidor' then base_amount else net_amount end);
  result:=private.build_commercial_proposal_plan_v1(base_policy,schedule_terms);
  monthly_rate:=(result->>'monthly_rate')::numeric;
  construction_net:=(quote->>'construction_net_amount')::numeric;
  construction_count:=coalesce((result->'plan_terms'->>'construction_count')::integer,0);
  if code='investidor' then
    work_remainder:=round(construction_net-balloons,2);
    if construction_net<=0 or work_remainder<0 then raise exception 'Revise os valores líquidos e balões da etapa de obras.'; end if;
  end if;
  for row in select value from jsonb_array_elements(result->'payment_plan') loop
    if code='investidor' and row->>'installment_type'='reforco' then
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
 price:=coalesce((calculated->>'sale_price')::numeric,round((p_terms->>'sale_price')::numeric,2));
 down_amount:=coalesce((calculated->>'down_payment')::numeric,round((p_terms->>'down_payment')::numeric,2));
 down_count:=coalesce((calculated->>'down_count')::integer,(p_terms->>'down_count')::integer,1);
 down_due:=(calculated->'plan_terms'->>'down_due')::date;
 months:=(p_terms->>'months')::integer;
 rate:=(calculated->>'monthly_rate')::numeric;
 balloons:=coalesce((calculated->>'balloon_total')::numeric,round(coalesce((p_terms->>'balloon_total')::numeric,0),2));
 plan:=calculated->'payment_plan';
 insert into public.crm_proposals(id,organization_id,project_id,unit_id,crm_record_id,contact_id,customer_name,customer_document,customer_email,customer_phone,status,approval_status,requires_approval,list_price,sale_price,down_payment,down_payment_installments_count,down_payment_first_due_date,installments_count,monthly_interest_rate,indexer,grace_months,balloon_total,payment_plan,conditions_text,negotiation_policy_id,created_by,amortization_method,commercial_plan,plan_terms)
 values(p_request_id,lead.organization_id,unit_row.project_id,unit_row.id,lead.id,lead.contact_id,lead.person_name,lead.cpf_cnpj,lead.email,lead.phone,'submetida','pendente',true,unit_row.list_price,price,down_amount,down_count,down_due,months,rate,case when code='a_vista' then null else policy.indexer end,(calculated->>'grace_months')::integer,balloons,plan,nullif(trim(p_terms->>'conditions'),''),policy.id,auth.uid(),method,code,calculated->'plan_terms') returning * into proposal;
 plan:=proposal.payment_plan;
 insert into public.crm_proposal_installments(organization_id,proposal_id,installment_number,installment_type,due_date,amount)
 select lead.organization_id,proposal.id,(x->>'installment_number')::int,x->>'installment_type',(x->>'due_date')::date,(x->>'amount')::numeric from jsonb_array_elements(plan) x;
 insert into public.crm_proposal_approvals(organization_id,proposal_id,requested_by,status,reason,snapshot)
 values(lead.organization_id,proposal.id,auth.uid(),'pendente','Proposta encaminhada pelo corretor para decisão da Diretoria.',jsonb_build_object('unit',unit_row.unit_code,'sale_price',price,'down_payment',down_amount,'installments',months,'amortization_method',method,'commercial_plan',code,'plan_terms',calculated->'plan_terms'));
 expiry:=now()+make_interval(hours=>greatest(coalesce(policy.reservation_validity_hours,24),1));
 update public.crm_unit_reservations set expires_at=expiry,metadata=metadata||jsonb_build_object('origin','broker_workspace') where proposal_id=proposal.id and status='ativa';
 insert into public.audit_logs(organization_id,user_id,action,entity,entity_id,new_data)
 values(lead.organization_id,auth.uid(),'broker_proposal_submitted','crm_proposals',proposal.id::text,jsonb_build_object('crm_record_id',lead.id,'unit_id',unit_row.id,'approval_status','pendente','reserved_until',expiry,'commercial_plan',code));
 return jsonb_build_object('id',proposal.id,'number',proposal.proposal_number,'reserved_until',expiry,'commercial_plan',code);
end $function$
;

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
  'policies',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'project_id',p.project_id,'name',p.name,'is_default',p.is_default,'min_down_payment_pct',p.min_down_payment_pct,'max_installments',p.max_installments,'monthly_interest_rate',p.monthly_interest_rate,'indexer',p.indexer,'grace_months',p.grace_months,'balloon_frequency_months',p.balloon_frequency_months,'reservation_validity_hours',p.reservation_validity_hours,'proposal_validity_days',p.proposal_validity_days,'max_down_payment_installments',p.max_down_payment_installments,'down_payment_frequency_days',p.down_payment_frequency_days,'down_payment_interest_rate',p.down_payment_interest_rate,'balloon_limit_pct',p.balloon_limit_pct,'allow_down_payment_installments',p.allow_down_payment_installments,'parameters',jsonb_build_object('interest_rate_tiers',p.parameters->'interest_rate_tiers','down_payment_options',p.parameters->'down_payment_options','annual_balloon_max_count',coalesce(p.parameters->'annual_balloon_max_count','4'::jsonb),'proposal_plans',p.parameters->'proposal_plans','proposal_calculation_version',p.parameters->'proposal_calculation_version','plan_options',p.parameters->'plan_options')) order by p.is_default desc,p.created_at desc),'[]') from public.crm_negotiation_parameters p where p.organization_id=p_organization_id and p.active and (p.valid_from is null or p.valid_from<=current_date) and (p.valid_until is null or p.valid_until>=current_date)),
  'lead_policies',(select coalesce(jsonb_agg(jsonb_build_object('record_id',r.id,'policy_id',c.negotiation_policy_id)),'[]') from public.crm_records r join public.crm_campaigns c on c.id=r.campaign_id and c.organization_id=r.organization_id where r.organization_id=p_organization_id and private.broker_can_read_record(r.organization_id,r.id) and c.negotiation_policy_id is not null),
  'proposals',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'crm_record_id',p.crm_record_id,'project_id',p.project_id,'unit_code',u.unit_code,'proposal_number',p.proposal_number,'status',p.status,'approval_status',p.approval_status,'sale_price',p.sale_price,'list_price',p.list_price,'discount_amount',p.discount_amount,'discount_pct',p.discount_pct,'financed_amount',p.financed_amount,'down_payment',p.down_payment,'installments_count',p.installments_count,'monthly_interest_rate',p.monthly_interest_rate,'indexer',p.indexer,'balloon_total',p.balloon_total,'conditions_text',p.conditions_text,'commercial_plan',p.commercial_plan,'plan_terms',p.plan_terms,'created_at',p.created_at,'rejection_reason',p.rejection_reason,'reservation_status',r.status,'reserved_until',r.expires_at) order by p.created_at desc),'[]') from public.crm_proposals p join public.crm_inventory_units u on u.id=p.unit_id and u.organization_id=p.organization_id left join public.crm_unit_reservations r on r.id=p.reservation_id and r.organization_id=p.organization_id where p.organization_id=p_organization_id and p.created_by=auth.uid() and private.broker_can_read_record(p.organization_id,p.crm_record_id))
 );
end $function$
;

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
  'sale_price',proposal.sale_price,'list_price',proposal.list_price,'discount_amount',proposal.discount_amount,'discount_pct',proposal.discount_pct,
  'financed_amount',proposal.financed_amount,'installments_count',proposal.installments_count,'grace_months',proposal.grace_months,
  'down_payment_installments_count',proposal.down_payment_installments_count,'down_payment',proposal.down_payment,'balloon_total',proposal.balloon_total,
  'monthly_interest_rate',proposal.monthly_interest_rate,'indexer',proposal.indexer,
  'amortization_method',proposal.amortization_method,'payment_plan',proposal.payment_plan,
  'conditions_text',proposal.conditions_text,'commercial_plan',proposal.commercial_plan,'plan_terms',proposal.plan_terms
 );
end $function$
;

CREATE OR REPLACE FUNCTION public.crm_accept_public_proposal(p_token uuid, p_signer_name text, p_document_last4 text, p_evidence jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  snap public.crm_proposal_public_snapshots%rowtype;
  p public.crm_proposals%rowtype;
  c public.crm_contracts%rowtype;
  existing_event public.signature_events%rowtype;
  event_id uuid;
  occurred_at timestamptz:=now();
  doc_hash text;
  evidence_hash text;
  expected_last4 text;
  supplied_last4 text;
  template_key_value text;
  consent_text_value text:=coalesce(p_evidence->>'consent_text','Declaro que li e aceito integralmente esta proposta comercial e autorizo a geração do contrato correspondente.');
begin
  if length(trim(coalesce(p_signer_name,'')))<3 then raise exception 'Informe o nome completo do aceitante'; end if;
  if coalesce((p_evidence->>'terms_accepted')::boolean,false) is not true then raise exception 'É necessário aceitar os termos da proposta'; end if;
  select * into snap from public.crm_proposal_public_snapshots where token=p_token and active and expires_at>now() for update;
  if snap.token is null then raise exception 'Proposta inválida ou expirada'; end if;
  select * into p from public.crm_proposals where id=snap.proposal_id for update;
  if p.id is null then raise exception 'Proposta não encontrada'; end if;
  if p.approval_status<>'aprovada' then raise exception 'A proposta ainda não foi aprovada'; end if;
  if p.status in ('rejeitada','recusada','expirada','cancelada') then raise exception 'A proposta não pode ser aceita'; end if;
  select * into existing_event from public.signature_events where entity_type='proposal' and entity_id=p.id and signer_role='customer' and action='accepted' order by created_at desc limit 1;
  if existing_event.id is not null then
    select * into c from public.crm_contracts where proposal_id=p.id order by created_at desc limit 1;
    if c.id is null then
      select template_key into template_key_value from public.crm_contract_templates where organization_id=p.organization_id and active and (project_id=p.project_id or project_id is null) order by (project_id=p.project_id) desc,created_at desc limit 1;
      insert into public.crm_contracts(organization_id,project_id,proposal_id,unit_id,contact_id,status,template_key,contract_data,generated_at,created_by,signature_status)
      values(p.organization_id,p.project_id,p.id,p.unit_id,p.contact_id,'gerado',coalesce(template_key_value,'promessa_compra_venda'),jsonb_build_object('proposal_number',p.proposal_number,'customer_name',p.customer_name,'commercial_plan',p.commercial_plan,'plan_terms',p.plan_terms,'installments_count',p.installments_count,'monthly_interest_rate',p.monthly_interest_rate,'balloon_total',p.balloon_total,'list_price',p.list_price,'sale_price',p.sale_price,'discount_amount',p.discount_amount,'discount_pct',p.discount_pct,'down_payment',p.down_payment,'financed_amount',p.financed_amount,'payment_plan',p.payment_plan,'installments',(select coalesce(jsonb_agg((row-'installment_number'-'installment_type')||jsonb_build_object('number',row->'installment_number','type',row->'installment_type') order by ordinal),'[]'::jsonb) from jsonb_array_elements(case when jsonb_typeof(p.payment_plan)='array' then p.payment_plan else '[]'::jsonb end) with ordinality item(row,ordinal)),'proposal_acceptance_event_id',existing_event.id,'proposal_document_hash',existing_event.document_hash),existing_event.created_at,p.created_by,'pendente_empresa') returning * into c;
    end if;
    return jsonb_build_object('accepted',true,'proposal_id',p.id,'proposal_number',p.proposal_number,'contract_id',c.id,'contract_number',c.contract_number,'document_hash',existing_event.document_hash,'evidence_hash',existing_event.evidence_hash,'accepted_at',existing_event.created_at,'idempotent',true);
  end if;
  expected_last4:=right(regexp_replace(coalesce(p.customer_document,''),'\D','','g'),4);
  supplied_last4:=right(regexp_replace(coalesce(p_document_last4,''),'\D','','g'),4);
  if expected_last4<>'' and expected_last4<>supplied_last4 then raise exception 'Documento do comprador não confere'; end if;
  doc_hash:=encode(extensions.digest(convert_to(snap.snapshot::text,'UTF8'),'sha256'),'hex');
  evidence_hash:=encode(extensions.digest(convert_to(doc_hash||'|'||trim(p_signer_name)||'|'||occurred_at::text||'|'||coalesce(p_evidence,'{}'::jsonb)::text,'UTF8'),'sha256'),'hex');
  insert into public.signature_events(organization_id,entity_type,entity_id,signer_role,action,signer_name,signer_document_hash,signer_document_last4,document_hash,evidence_hash,ip_address,user_agent,accept_language,timezone,geolocation,consent_text,consent_version,evidence,created_at)
  values(p.organization_id,'proposal',p.id,'customer','accepted',trim(p_signer_name),case when p.customer_document is null then null else encode(extensions.digest(convert_to(p.customer_document,'UTF8'),'sha256'),'hex') end,nullif(supplied_last4,''),doc_hash,evidence_hash,p_evidence->>'ip_address',p_evidence->>'user_agent',p_evidence->>'accept_language',p_evidence->>'timezone',case when coalesce((p_evidence->>'geolocation_consent')::boolean,false) then p_evidence->'geolocation' else null end,consent_text_value,coalesce(p_evidence->>'consent_version','1.0'),p_evidence,occurred_at)
  returning id into event_id;
  update public.crm_proposals set status='aceita',accepted_at=coalesce(accepted_at,occurred_at),acceptance_event_id=event_id,acceptance_hash=doc_hash,updated_at=now() where id=p.id;
  select * into c from public.crm_contracts where proposal_id=p.id for update;
  if c.id is null then
    select template_key into template_key_value from public.crm_contract_templates where organization_id=p.organization_id and active and (project_id=p.project_id or project_id is null) order by (project_id=p.project_id) desc,created_at desc limit 1;
    insert into public.crm_contracts(organization_id,project_id,proposal_id,unit_id,contact_id,status,template_key,contract_data,generated_at,created_by,signature_status)
    values(p.organization_id,p.project_id,p.id,p.unit_id,p.contact_id,'gerado',coalesce(template_key_value,'promessa_compra_venda'),jsonb_build_object('proposal_number',p.proposal_number,'customer_name',p.customer_name,'commercial_plan',p.commercial_plan,'plan_terms',p.plan_terms,'installments_count',p.installments_count,'monthly_interest_rate',p.monthly_interest_rate,'balloon_total',p.balloon_total,'list_price',p.list_price,'sale_price',p.sale_price,'discount_amount',p.discount_amount,'discount_pct',p.discount_pct,'down_payment',p.down_payment,'financed_amount',p.financed_amount,'payment_plan',p.payment_plan,'installments',(select coalesce(jsonb_agg((row-'installment_number'-'installment_type')||jsonb_build_object('number',row->'installment_number','type',row->'installment_type') order by ordinal),'[]'::jsonb) from jsonb_array_elements(case when jsonb_typeof(p.payment_plan)='array' then p.payment_plan else '[]'::jsonb end) with ordinality item(row,ordinal)),'proposal_acceptance_event_id',event_id,'proposal_document_hash',doc_hash),occurred_at,p.created_by,'pendente_empresa') returning * into c;
  end if;
  return jsonb_build_object('accepted',true,'proposal_id',p.id,'proposal_number',p.proposal_number,'contract_id',c.id,'contract_number',c.contract_number,'document_hash',doc_hash,'evidence_hash',evidence_hash,'accepted_at',occurred_at,'idempotent',false);
end $function$
;

-- Update the existing Solaris policy only. Stock prices, campaign links and
-- existing proposal/contract snapshots are not modified.
do $guard$
begin
  if (select count(*) from public.crm_negotiation_parameters p
      join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
      where project.name='Residencial Solaris Home & Resort' and p.name='Política comercial Solaris — 2026.11' and p.active)<>1 then
    raise exception 'A atualização requer exatamente uma política Solaris ativa.';
  end if;
end $guard$;

with eligible as (
  select p.id,to_jsonb(p) as old_data from public.crm_negotiation_parameters p
  join public.projects project on project.id=p.project_id and project.organization_id=p.organization_id
  where project.name='Residencial Solaris Home & Resort' and p.name='Política comercial Solaris — 2026.11' and p.active
  for update of p
), updated as (
  update public.crm_negotiation_parameters p
  set max_installments=240,
    description='Cálculo comercial v2. Flex em até 240 parcelas: 0,33% a.m. até 96x, 0,50% a.m. até 120x, 0,60% a.m. até 180x e 0,85% a.m. até 240x; balões capitalizados à mesma taxa mensal do financiamento. Pagamento à vista com 18% de desconto. Safra com entrada à vista e 1 a 4 balões anuais sem juros, com desconto linear de 10% a 0%. Investidor/Construtor: entrada de 10%, obras de 20% com desconto linear de 10% a 0% em 1 a 24 parcelas e saldo de 70% em 120, 180 ou 240 parcelas. Os descontos de cada plano incidem uma vez sobre o valor base negociado; os limites administrativos e o preço mínimo da unidade são verificados sobre o valor líquido final. Correção pelo indexador vigente nos planos parcelados.',
    parameters=p.parameters||jsonb_build_object(
      'proposal_calculation_version',2,'plan_options','[96,120,180,240]'::jsonb,
      'interest_rate_tiers','[{"max_installments":96,"monthly_interest_rate":0.0033},{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.006},{"max_installments":240,"monthly_interest_rate":0.0085}]'::jsonb,
      'proposal_plans',(p.parameters->'proposal_plans')||jsonb_build_object(
        'a_vista',coalesce(p.parameters->'proposal_plans'->'a_vista','{}'::jsonb)||'{"enabled":true,"discount_pct":0.18}'::jsonb,
        'flex',(p.parameters->'proposal_plans'->'flex')||'{"balloon_interest_mode":"compound_monthly"}'::jsonb,
        'safra',(p.parameters->'proposal_plans'->'safra')||'{"max_discount_pct":0.1,"max_balloon_count":4}'::jsonb,
        'investidor',(p.parameters->'proposal_plans'->'investidor')||'{"construction_discount_max_pct":0.1,"allowed_terms":[120,180,240],"interest_rate_tiers":[{"max_installments":120,"monthly_interest_rate":0.005},{"max_installments":180,"monthly_interest_rate":0.0075},{"max_installments":240,"monthly_interest_rate":0.0085}]}'::jsonb
      )
    ),updated_at=now()
  from eligible where p.id=eligible.id
  returning p.id,p.organization_id,eligible.old_data,to_jsonb(p) as new_data
)
insert into public.audit_logs(organization_id,user_id,action,entity,entity_id,old_data,new_data)
select organization_id,auth.uid(),'commercial_pricing_v2_enabled','crm_negotiation_parameters',id::text,
  old_data-'created_by'-'updated_by',new_data-'created_by'-'updated_by' from updated;

notify pgrst,'reload schema';
