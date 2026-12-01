-- Capability only: sequential construction payments activated after frontend deployment.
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
  reference_date date; parallel_flex boolean;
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
  parallel_flex:=code='flex' and coalesce(config->>'financing_start_rule','')='proposal_plus_30_days';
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
  if parallel_flex then
    reference_date:=(terms->>'schedule_reference_date')::date;
    if reference_date is distinct from (now() at time zone 'America/Sao_Paulo')::date
      or terms->>'financing_start_rule' is distinct from 'proposal_plus_30_days'
      or policy.grace_months is distinct from 0 then
      raise exception 'A regra de início do Flex mudou. Atualize a simulação: o saldo começa em 30 dias, em paralelo à entrada.';
    end if;
    earliest_monthly:=reference_date+30;
    if (terms->>'first_due')::date is distinct from earliest_monthly then
      raise exception 'No Flex, a primeira mensal deve vencer 30 dias após a data da proposta, independentemente das parcelas da entrada.';
    end if;
  end if;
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
    if config->>'construction_start_rule'='after_entry' and construction_first<earliest_monthly then
      raise exception 'No Plano Construtor, a primeira parcela de obras deve vencer no mês seguinte à última parcela da entrada.';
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
  if code='investidor' and config->>'construction_start_rule'='after_entry' then
    canonical:=canonical||jsonb_build_object('construction_start_rule','after_entry');
  end if;
  if parallel_flex then canonical:=canonical||jsonb_build_object('financing_start_rule','proposal_plus_30_days','schedule_reference_date',reference_date); end if;
  return jsonb_build_object('commercial_plan',code,'payment_plan',plan,'plan_terms',canonical,
    'monthly_rate',rate,'down_rate',entry_rate,'grace_months',policy.grace_months,
    'principal',principal,'construction_total',construction_amount,'effective_policy',to_jsonb(policy));
end $function$
;
revoke all on function private.build_commercial_proposal_plan_v1(public.crm_negotiation_parameters,jsonb) from public,anon,authenticated;
