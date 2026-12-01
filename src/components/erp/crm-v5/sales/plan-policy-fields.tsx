"use client";

import { useState } from "react";
import { getProposalPlanConfig, getProposalPlanPolicy, proposalPlans, quoteProposalPlan, type ProposalPlanCode } from "@/lib/proposal-plans";
import { interestTiers } from "@/lib/commercial-policy";
import type { NegotiationPolicy } from "./types";

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const fieldName = (field: string) => `plan_investidor_${field}`;

function configuredPlan(policy: NegotiationPolicy | null, code: ProposalPlanCode) {
  return getProposalPlanConfig(policy ?? undefined, code) ?? (!policy && code === "flex" ? { enabled: true } : undefined);
}

function readNumber(form: FormData, field: string, label: string): number {
  const raw = form.get(fieldName(field));
  if (raw === null || String(raw).trim() === "") throw new Error(`Preencha ${label} do Plano Investidor/Construtor.`);
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`Revise ${label} do Plano Investidor/Construtor.`);
  return value;
}

function readPlanNumber(form: FormData, field: string, label: string, minimum: number, maximum: number): number {
  const raw = form.get(field), value = Number(raw);
  if (raw === null || String(raw).trim() === "" || !Number.isFinite(value) || value < minimum || value > maximum) throw new Error(`Revise ${label}.`);
  return value;
}

/** Preserve all existing commercial parameters and edit only configured modalities. */
export function readProposalPlanParameters(policy: NegotiationPolicy | null, form: FormData): Record<string, unknown> {
  const parameters = { ...(policy?.parameters ?? {}) };
  const original = isRecord(parameters.proposal_plans) ? parameters.proposal_plans : {};
  const plans: Record<string, unknown> = { ...original };
  const enabled = Object.fromEntries(proposalPlans.map(plan => [plan.id, false])) as Record<ProposalPlanCode, boolean>;
  const modern = parameters.proposal_calculation_version === 2;
  for (const plan of proposalPlans) {
    const config = configuredPlan(policy, plan.id);
    if (!config) continue; // A checkbox cannot create an unconfigured commercial plan.
    const existing = original[plan.id];
    enabled[plan.id] = form.get(`plan_${plan.id}_enabled`) === "on";
    if (!(plan.id === "flex" && original.flex === undefined && enabled.flex)) {
      plans[plan.id] = { ...(isRecord(existing) ? existing : {}), enabled: enabled[plan.id] };
    }
  }
  if (modern && enabled.flex && Array.isArray(parameters.interest_rate_tiers)) {
    parameters.interest_rate_tiers = parameters.interest_rate_tiers.map(tier => {
      if (!isRecord(tier) || !Number.isInteger(tier.max_installments) || Number(tier.max_installments) < 1) throw new Error("Revise os prazos configurados do Plano Flex.");
      return { ...tier, monthly_interest_rate: readPlanNumber(form, `plan_flex_rate_${tier.max_installments}`, `os juros do Flex em até ${tier.max_installments} parcelas`, 0, 10) / 100 };
    });
  }
  if (modern && enabled.a_vista) {
    plans.a_vista = { ...(isRecord(plans.a_vista) ? plans.a_vista : {}), discount_pct: readPlanNumber(form, "plan_a_vista_discount_pct", "o desconto do pagamento à vista", 0, 99.99) / 100 };
  }
  if (modern && enabled.safra) {
    const count = readPlanNumber(form, "plan_safra_max_balloon_count", "o máximo de balões do Safra", 2, 4);
    if (!Number.isInteger(count)) throw new Error("O limite de balões do Safra deve ser um número inteiro de 2 a 4.");
    plans.safra = { ...(isRecord(plans.safra) ? plans.safra : {}), max_discount_pct: readPlanNumber(form, "plan_safra_max_discount_pct", "o desconto máximo do Safra", 0, 99.99) / 100, max_balloon_count: count };
  }
  const investor = getProposalPlanConfig(policy ?? undefined, "investidor");
  if (investor && enabled.investidor) {
    if (!Array.isArray(investor.allowed_terms) || !Array.isArray(investor.interest_rate_tiers)) {
      throw new Error("Os prazos do Investidor/Construtor não estão configurados. Revise o cadastro antes de ativar essa modalidade.");
    }
    const entryPct = Number((readNumber(form, "down_pct", "o percentual da entrada") / 100).toFixed(6));
    const constructionPct = Number((readNumber(form, "construction_pct", "o percentual de obras") / 100).toFixed(6));
    if (entryPct <= 0 || constructionPct <= 0 || entryPct + constructionPct >= 1) {
      throw new Error("Entrada e obras do Plano Investidor/Construtor devem ser maiores que zero e somar menos de 100%, preservando o saldo financiado.");
    }
    const maxConstruction = readNumber(form, "construction_count", "o prazo máximo de obras");
    const balloonCount = readNumber(form, "balloon_count", "a quantidade de balões");
    const balloonFrequency = readNumber(form, "balloon_frequency", "a frequência dos balões");
    if (balloonCount > 0 && balloonCount * balloonFrequency > maxConstruction) {
      throw new Error("O último balão do Investidor/Construtor deve vencer dentro do prazo máximo das obras.");
    }
    const tiers = investor.interest_rate_tiers?.map(tier => ({
      ...tier,
      monthly_interest_rate: Number((readNumber(form, `rate_${tier.max_installments}`, `os juros para ${tier.max_installments} parcelas`) / 100).toFixed(6)),
    }));
    plans.investidor = {
      ...original.investidor as Record<string, unknown>,
      enabled: true,
      down_payment_pct: entryPct,
      max_down_payment_installments: readNumber(form, "down_count", "o máximo de parcelas da entrada"),
      construction_pct: constructionPct,
      max_construction_installments: maxConstruction,
      interest_rate_tiers: tiers,
      construction_balloon_count: balloonCount,
      construction_balloon_amount: readNumber(form, "balloon_amount", "o valor de cada balão"),
      construction_balloon_frequency_months: balloonFrequency,
      ...(modern ? { construction_discount_max_pct: readPlanNumber(form, "plan_investidor_construction_discount_max_pct", "o desconto máximo das obras", 0, 99.99) / 100 } : {}),
    };
    if (!policy || !getProposalPlanPolicy({ ...policy, parameters: { ...parameters, proposal_plans: plans } }, "investidor")) {
      throw new Error("Revise os limites do Investidor/Construtor: parcelas e frequência devem ser inteiras, juros entre 0% e 10% ao mês e balões compatíveis com as obras. Os prazos de financiamento configurados devem ser preservados.");
    }
  }
  if (!Object.values(enabled).some(Boolean)) throw new Error("Mantenha pelo menos uma modalidade ativa para permitir novas propostas.");
  if (modern && policy) {
    const candidate = { ...policy, parameters: { ...parameters, proposal_plans: plans } };
    for (const plan of proposalPlans.filter(plan => enabled[plan.id])) {
      if (!getProposalPlanPolicy(candidate, plan.id) || !quoteProposalPlan({ baseAmount: 100000, commercialPlan: plan.id, policy: candidate, balloonCount: 1, constructionCount: 1 })) {
        throw new Error(`As condições de ${plan.title} estão incompletas ou inválidas. Revise os descontos, os prazos e a regra dos balões antes de salvar.`);
      }
    }
  }
  if (Object.keys(plans).length > 0 || parameters.proposal_plans !== undefined) parameters.proposal_plans = plans;
  return parameters;
}

export function ProposalPlanPolicyFields({ policy, disabled = false }: { policy: NegotiationPolicy | null; disabled?: boolean }) {
  const [enabled, setEnabled] = useState(() => Object.fromEntries(proposalPlans.map(plan => [plan.id, configuredPlan(policy, plan.id)?.enabled ?? false])) as Record<ProposalPlanCode, boolean>);
  const investor = getProposalPlanConfig(policy ?? undefined, "investidor");
  const cash = getProposalPlanConfig(policy ?? undefined, "a_vista");
  const safra = getProposalPlanConfig(policy ?? undefined, "safra");
  const flex = getProposalPlanConfig(policy ?? undefined, "flex");
  const modern = policy?.parameters?.proposal_calculation_version === 2;
  const flexTiers = modern && policy && Array.isArray(policy.parameters?.interest_rate_tiers) ? interestTiers(policy) : [];
  const tiers = Array.isArray(investor?.interest_rate_tiers) ? investor.interest_rate_tiers : [];
  return <section aria-labelledby="policy-plans-title">
    <h3 id="policy-plans-title">Modalidades de proposta</h3>
    <p>Defina quais planos estarão disponíveis aos corretores. As propostas já registradas mantêm suas condições.</p>
    <div className="form-grid three">
      {proposalPlans.map(plan => {
        const config = configuredPlan(policy, plan.id);
        return <label className="checkbox-line" key={plan.id}>
          <input name={`plan_${plan.id}_enabled`} type="checkbox" disabled={disabled || !config} checked={enabled[plan.id]} onChange={event => setEnabled(previous => ({ ...previous, [plan.id]: event.target.checked }))} />
          <span>{plan.title}{!config && <small> · Não configurado nesta política</small>}</span>
        </label>;
      })}
    </div>
    <p className="hint">O Flex segue os juros e limites da política comercial. O Safra permite entrada à vista e saldo em até 4 balões anuais, sem juros e sem parcelas mensais. O corretor define o primeiro vencimento anual após a entrada. A correção monetária pelo índice vigente permanece aplicável.</p>
    {modern && flex && <details open><summary>Condições do Plano Flex</summary>
      <fieldset className="form-grid three" disabled={disabled || !enabled.flex} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        {flexTiers.map(tier => <label key={tier.max_installments}>Juros do Flex até {tier.max_installments}x (% a.m.)<input name={`plan_flex_rate_${tier.max_installments}`} type="number" min="0" max="10" step="0.001" required defaultValue={tier.monthly_interest_rate * 100} /></label>)}
      </fieldset>
      <p className="hint">Os balões seguem a mesma taxa mensal do financiamento, com juros compostos até cada vencimento. O capital, os juros e a correção monetária são apresentados separadamente.</p>
    </details>}
    {modern && cash && <details open><summary>Condições do pagamento à vista</summary>
      <fieldset className="form-grid three" disabled={disabled || !enabled.a_vista} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}><label>Desconto à vista (%)<input name="plan_a_vista_discount_pct" type="number" min="0" max="99.99" step="0.01" required defaultValue={cash.discount_pct === undefined ? "" : cash.discount_pct * 100} /></label></fieldset>
      <p className="hint">O desconto incide sobre o preço-base. O valor líquido é pago em uma única parcela, sem juros e sem correção monetária.</p>
    </details>}
    {modern && safra && <details open><summary>Condições do Plano Safra</summary>
      <fieldset className="form-grid three" disabled={disabled || !enabled.safra} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <label>Desconto com 1 balão (%)<input name="plan_safra_max_discount_pct" type="number" min="0" max="99.99" step="0.01" required defaultValue={safra.max_discount_pct === undefined ? "" : safra.max_discount_pct * 100} /></label>
        <label>Máximo de balões anuais<input name="plan_safra_max_balloon_count" type="number" min="2" max="4" step="1" required defaultValue={safra.max_balloon_count ?? ""} /></label>
      </fieldset>
      <p className="hint">O desconto cai linearmente conforme aumenta o número de balões, chegando a zero na quantidade máxima. Entrada à vista e saldo anual sem juros; o índice de correção contratado permanece aplicável.</p>
    </details>}
    {investor ? <details open><summary>Condições do Plano Investidor/Construtor</summary>
      <p>Entrada e obras sem juros. O percentual restante compõe o saldo financiado. Os balões integram o valor das obras.</p>
      <fieldset className="form-grid three" disabled={disabled || !enabled.investidor} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <label>Entrada do plano (%)<input name={fieldName("down_pct")} type="number" min="0.01" max="99.99" step="0.01" required defaultValue={investor.down_payment_pct === undefined ? "" : investor.down_payment_pct * 100} /></label>
        <label>Máximo de parcelas da entrada<input name={fieldName("down_count")} type="number" min="1" max="36" step="1" required defaultValue={investor.max_down_payment_installments ?? ""} /></label>
        <label>Obras (%)<input name={fieldName("construction_pct")} type="number" min="0.01" max="99.99" step="0.01" required defaultValue={investor.construction_pct === undefined ? "" : investor.construction_pct * 100} /></label>
        <label>Máximo de parcelas das obras<input name={fieldName("construction_count")} type="number" min="1" max="360" step="1" required defaultValue={investor.max_construction_installments ?? ""} /></label>
        {modern && <label>Desconto das obras em 1 parcela (%)<input name="plan_investidor_construction_discount_max_pct" type="number" min="0" max="99.99" step="0.01" required defaultValue={investor.construction_discount_max_pct === undefined ? "" : investor.construction_discount_max_pct * 100} /></label>}
        {tiers.map(tier => <label key={tier.max_installments}>Juros do saldo em {tier.max_installments}x (% a.m.)<input name={fieldName(`rate_${tier.max_installments}`)} type="number" min="0" max="10" step="0.001" required defaultValue={tier.monthly_interest_rate * 100} /></label>)}
        <label>Quantidade de balões de obras<input name={fieldName("balloon_count")} type="number" min="0" max="30" step="1" required defaultValue={investor.construction_balloon_count ?? ""} /><small>Zero desabilita os balões neste plano.</small></label>
        <label>Valor de cada balão (R$)<input name={fieldName("balloon_amount")} type="number" min="0" max="1000000000" step="0.01" required defaultValue={investor.construction_balloon_amount ?? ""} /></label>
        <label>Frequência dos balões (meses)<input name={fieldName("balloon_frequency")} type="number" min="1" max="360" step="1" required defaultValue={investor.construction_balloon_frequency_months ?? ""} /></label>
      </fieldset>
      <p className="hint">Prazos do saldo: {Array.isArray(investor.allowed_terms) ? investor.allowed_terms.join(" ou ") : "não configurados"} parcelas. Os balões são oferecidos no prazo máximo das obras, desde que caibam no valor dessa etapa.</p>
      {modern && <p className="hint">O desconto incide somente sobre o valor das obras e diminui linearmente até zero no prazo máximo configurado. A entrada e o saldo financiado continuam calculados sobre o preço-base.</p>}
    </details> : <p className="hint">O Investidor/Construtor ficará disponível quando suas condições forem cadastradas para este empreendimento.</p>}
  </section>;
}
