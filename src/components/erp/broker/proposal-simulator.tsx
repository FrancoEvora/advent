"use client";

import { useRef, useState, type FormEvent } from "react";
import { getSupabase } from "@/lib/supabase";
import { CurrencyInput } from "../crm-v5/sales/currency-input";
import { calendarMonth, nextMonthlyDate, methodLabels, roundMoney, type AmortizationMethod } from "@/lib/broker-payment-plan";
import { buildProposalPlan, getProposalPlanConfig, getProposalPlanPolicy, proposalPercentageAmount, proposalFlexFirstDue, proposalPlanDefaultSafraDate, proposalPlanLabel, proposalPlanMinimumBalanceDate, proposalPlans, quoteProposalPlan, type ProposalPlanCode } from "@/lib/proposal-plans";
import { interestTiers, maximumBalloons, percentLabel, policyEntryRate, policyMonthlyRate } from "@/lib/commercial-policy";
import { policyForUnit } from "@/lib/unit-commercial-policy";
import type { BrokerProposalDocument } from "@/lib/broker-proposal-pdf";
import { proposalCorrectionDescription } from "@/lib/proposal-correction";
import { BrokerPdfActions } from "./broker-pdf-actions";
import { money, today } from "./broker-format";
import type { BrokerData } from "./load-broker-data";
import type { SalesData } from "../crm-v5/sales/types";
import { proposalCompliance } from "../crm-v5/sales/utils";
import { saveGeneralProposal } from "../crm-v5/sales/save-general-proposal";
export type ProposalSimulatorData = Pick<BrokerData, "data" | "units"> & { crm: Pick<BrokerData["crm"], "records">; commerce: Pick<BrokerData["commerce"], "policies" | "lead_policies"> };
import { SmartPaymentAssistant } from "./smart-payment-assistant";
import type { SmartPaymentAlternative } from "@/lib/smart-payment";
import { BrokerLeadSelect } from "./broker-lead-select";
import styles from "./broker-workspace.module.css";

const dateLabel = (value: string) => value ? value.split("-").reverse().join("/") : "—";
const rowLabels = { entrada: "Entrada", reforco: "Obras", mensal: "Mensal", balao: "Balão" };

function findPolicy(loaded: ProposalSimulatorData, leadId: string, projectId?: string, blockCode?: string) {
  const linked = loaded.commerce.lead_policies.find(row => row.record_id === leadId)?.policy_id;
  const selected = loaded.commerce.policies.filter(row => row.project_id === projectId && row.active !== false && (!row.valid_from || row.valid_from <= today()) && (!row.valid_until || row.valid_until >= today()) && (!linked || row.id === linked))
    .sort((a, b) => Number(b.is_default) - Number(a.is_default))[0];
  return policyForUnit(selected, projectId ? { project_id: projectId, block_code: blockCode } : undefined);
}

export function ProposalSimulator({ loaded, initialLeadId, initialUnitId, close, done, sales, embedded = false }: { embedded?: boolean; sales?: SalesData; loaded: ProposalSimulatorData; initialLeadId?: string; initialUnitId?: string; close: () => void; done: (message: string) => Promise<void> }) {
  const corporate = Boolean(sales);
  const [projectId, setProjectId] = useState(loaded.units.find(row => row.id === initialUnitId)?.project_id || loaded.data.projects[0]?.id || "");
  const initial = loaded.units.find(unit => unit.id === initialUnitId);
  const initialPolicy = findPolicy(loaded, initialLeadId || "", initial?.project_id || (corporate ? projectId : undefined), initial?.block_code);
  const [leadId, setLeadId] = useState(initialLeadId || "");
  const [unitId, setUnitId] = useState(initialUnitId || "");
  const [price, setPrice] = useState(Number(initial?.list_price || 0));
  const [downPercentDraft, setDownPercent] = useState<number | string>(Number(initialPolicy?.min_down_payment_pct ?? 0.1) * 100);
  const [requestedDownCount, setDownCount] = useState(1);
  const [months, setMonths] = useState(initialPolicy?.max_installments || 120);
  const [withBalloons, setWithBalloons] = useState(false);
  const [balloonPercentDraft, setBalloonPercent] = useState<number | string>(Number(initialPolicy?.balloon_limit_pct ?? 0.4) * 100);
  const [requestedBalloonCount, setBalloonCount] = useState(4);
  const [downDueOverride, setDownDueOverride] = useState<string | null>(null);
  const [firstDueOverride, setFirstDueOverride] = useState<string | null>(null);
  const [method, setMethod] = useState<AmortizationMethod>("price");
  const [conditions, setConditions] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [commercialPlan, setCommercialPlan] = useState<ProposalPlanCode>("flex");
  const [constructionCount, setConstructionCount] = useState(24);
  const [constructionDueOverride, setConstructionDueOverride] = useState<string | null>(null);
  const [balloonDueOverride, setBalloonDueOverride] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);
  const request = useRef<{ key: string; id: string } | null>(null);
  const lead = loaded.crm.records.find(row => row.id === leadId);
  const unit = loaded.units.find(row => row.id === unitId);
  const basePolicy = findPolicy(loaded, leadId, unit?.project_id || (corporate ? projectId : undefined), unit?.block_code);
  const policy = getProposalPlanPolicy(basePolicy, commercialPlan);
  const configuration = getProposalPlanConfig(basePolicy, commercialPlan);
  const investor = commercialPlan === "investidor";
  const seasonal = commercialPlan === "safra";
  const cash = commercialPlan === "a_vista";
  const maxSafraBalloons = Number(configuration?.max_balloon_count || 4);
  const safraBalloonCount = Math.min(requestedBalloonCount, maxSafraBalloons);
  const pricingRequired = basePolicy?.parameters?.proposal_calculation_version === 2;
  const downPercent = Number(downPercentDraft);
  const downCount = seasonal || cash ? 1 : requestedDownCount;
  const entryDiscountEnabled = pricingRequired && configuration?.entry_discount_max_pct !== undefined && (investor || commercialPlan === "flex");
  const commercialQuote = pricingRequired ? quoteProposalPlan({ baseAmount: price, commercialPlan, policy: basePolicy, balloonCount: seasonal ? safraBalloonCount : requestedBalloonCount, constructionCount, downCount, downPaymentPercent: downPercentDraft === "" ? NaN : downPercent }) : undefined;
  const salePrice = commercialQuote?.net_amount ?? price;
  const balloonPercent = Number(balloonPercentDraft);
  const validDownDraft = downPercentDraft !== "" && Number.isFinite(downPercent);
  const validBalloonDraft = balloonPercentDraft !== "" && Number.isFinite(balloonPercent);
  const generalUnit = sales?.units.find(row => row.id === unitId);
  const generalPolicy = getProposalPlanPolicy(policyForUnit(sales?.policies.find(row => row.id === basePolicy?.id), unit), commercialPlan);
  const down = commercialQuote?.entry_net_amount ?? (cash ? salePrice : pricingRequired ? (proposalPercentageAmount(investor ? price : salePrice, downPercent) || 0) : roundMoney((investor ? price : salePrice) * (Number.isFinite(downPercent) ? downPercent : 0) / 100));
  const monthlyRate = policyMonthlyRate(policy, months);
  const downRate = policyEntryRate(policy, downCount);
  const downFrequency = policy?.down_payment_frequency_days || 30;
  const parallelFlex = commercialPlan === "flex" && configuration?.financing_start_rule === "proposal_plus_30_days";
  const scheduleReferenceDate = parallelFlex ? today() : undefined;
  const financingStartRule = parallelFlex ? "proposal_plus_30_days" as const : undefined;
  const flexFirstDue = proposalFlexFirstDue(scheduleReferenceDate);
  const downDue = downDueOverride ?? (downCount > 1 ? parallelFlex ? flexFirstDue : calendarMonth(today(), 1) : today());
  const constructionTotal = investor ? commercialQuote?.construction_net_amount ?? roundMoney(price * Number(configuration?.construction_pct || 0)) : 0;
  const maxConstructionCount = Number(configuration?.max_construction_installments || 24);
  const sequentialConstruction = investor && configuration?.construction_start_rule === "after_entry";
  const constructionStartRule = sequentialConstruction ? "after_entry" as const : undefined;
  const minimumConstructionDue = sequentialConstruction ? proposalPlanMinimumBalanceDate(downDue, downCount, downFrequency) : downDue;
  const constructionFirstDue = constructionDueOverride ?? (sequentialConstruction ? minimumConstructionDue : downCount > 1 ? downDue : calendarMonth(downDue, 1));
  const suggestedFirstDue = parallelFlex ? flexFirstDue : investor ? proposalPlanMinimumBalanceDate(downDue, downCount, downFrequency, constructionFirstDue, constructionCount) : nextMonthlyDate(downDue, downCount, downFrequency);
  const firstDue = parallelFlex ? flexFirstDue : firstDueOverride ?? suggestedFirstDue;
  const firstBalloonDue = balloonDueOverride ?? (seasonal ? proposalPlanDefaultSafraDate(downDue, downCount, downFrequency) : calendarMonth(firstDue, (policy?.balloon_frequency_months || 12) - 1 + (policy?.grace_months || 0)));
  const seasonalBalance = seasonal ? roundMoney(Math.max(0, salePrice - down)) : 0;
  const investorBalloonCount = Number(configuration?.construction_balloon_count || 0);
  const investorBalloonAmount = Number(configuration?.construction_balloon_amount || 0);
  const maxBalloonCount = investor ? (constructionCount === maxConstructionCount && constructionTotal >= investorBalloonCount * investorBalloonAmount ? investorBalloonCount : 0) : seasonal ? maxSafraBalloons : maximumBalloons(policy, months);
  const balloonCount = cash ? 0 : seasonal ? (seasonalBalance > 0 || pricingRequired ? safraBalloonCount : 0) : withBalloons ? (investor ? maxBalloonCount : Math.min(requestedBalloonCount, maxBalloonCount)) : 0;
  const balloons = cash ? 0 : seasonal ? seasonalBalance : withBalloons ? (investor ? roundMoney(investorBalloonCount * investorBalloonAmount) : pricingRequired ? (proposalPercentageAmount(entryDiscountEnabled ? price : salePrice, balloonPercent) || 0) : roundMoney(salePrice * (Number.isFinite(balloonPercent) ? balloonPercent : 0) / 100)) : 0;
  const principal = roundMoney(salePrice - down - (investor ? constructionTotal : balloons));
  const plan = pricingRequired && !commercialQuote ? [] : buildProposalPlan({ constructionStartRule, financingStartRule, scheduleReferenceDate, commercialPlan, commercialQuote, salePrice, downPayment: down, downCount, downDue, downRate, downFrequencyDays: downFrequency, months, monthlyRate, method, firstDue, graceMonths: policy?.grace_months || 0, balloonTotal: balloons, balloonCount, balloonFrequency: policy?.balloon_frequency_months || 12, constructionTotal, constructionCount, constructionFirstDue, firstBalloonDue: seasonal ? firstBalloonDue : undefined });
  const monthlyTotals = Object.entries(plan.reduce<Record<string, { entrada: number; reforco: number; mensal: number; balao: number; total: number }>>((totals, row) => {
    const month = row.due_date.slice(0, 7);
    const subtotal = totals[month] ??= { entrada: 0, reforco: 0, mensal: 0, balao: 0, total: 0 };
    subtotal[row.installment_type] += row.amount; subtotal.total += row.amount;
    return totals;
  }, {})).sort(([a], [b]) => a.localeCompare(b));
  const firstOverlap = monthlyTotals.find(([, row]) => row.entrada > 0 && row.mensal > 0);
  const monthlyRows = plan.filter(row => row.installment_type === "mensal");
  const entryRows = plan.filter(row => row.installment_type === "entrada");
  const balloonRows = plan.filter(row => row.installment_type === "balao");
  const constructionRows = plan.filter(row => row.installment_type === "reforco");
  const balloonPayments = roundMoney(balloonRows.reduce((sum, row) => sum + row.amount, 0));
  const balloonInterest = roundMoney(balloonRows.reduce((sum, row) => sum + (row.interest_amount || 0), 0));
  const interestOnBalloons = commercialQuote?.balloon_interest_mode === "compound_monthly";
  const total = roundMoney(plan.reduce((sum, row) => sum + row.amount, 0));
  const maxDownCount = policy?.allow_down_payment_installments === false ? 1 : policy?.max_down_payment_installments || 1;
  const minDownPercent = Number(policy?.min_down_payment_pct ?? 0.1) * 100;
  const maxBalloonPercent = Number(policy?.balloon_limit_pct ?? 0.4) * 100;
  const allowedTerms = configuration?.allowed_terms || [];
  const validTerm = seasonal || cash ? months === 0 : Number.isInteger(months) && months >= 1 && months <= (policy?.max_installments || 0) && (!investor || allowedTerms.includes(months));
  const validAmounts = price > 0 && salePrice > 0 && (!pricingRequired || Boolean(commercialQuote)) && principal >= 0
    && (cash || (validDownDraft && downPercent >= minDownPercent && downPercent <= 100))
    && (!investor || (Math.abs(downPercent - minDownPercent) < 0.00001 && Number.isInteger(constructionCount) && constructionCount >= 1 && constructionCount <= maxConstructionCount))
    && (cash || (seasonal ? (pricingRequired ? balloons > 0 && balloonCount >= 1 && balloonCount <= maxSafraBalloons : balloons === 0 ? balloonCount === 0 : balloonCount >= 1 && balloonCount <= maxSafraBalloons)
      : !withBalloons || (balloonCount > 0 && (investor ? balloons <= constructionTotal : validBalloonDraft && balloonPercent > 0 && balloonPercent <= maxBalloonPercent))));
  const validSchedule = plan.length > 0 && downDue >= today() && (cash || (seasonal ? balloons === 0 || firstBalloonDue >= suggestedFirstDue : firstDue >= suggestedFirstDue && (!investor || constructionFirstDue >= minimumConstructionDue)));
  const planTerms = { ...(parallelFlex ? { financing_start_rule: financingStartRule, schedule_reference_date: scheduleReferenceDate } : {}), first_due: seasonal || cash ? null : firstDue, down_due: downDue, balloon_count: balloonCount, ...(commercialQuote ? { pricing: commercialQuote } : {}), ...(investor ? { ...(sequentialConstruction ? { construction_start_rule: constructionStartRule } : {}), construction_total: constructionTotal, construction_count: constructionCount, construction_first_due: constructionFirstDue } : {}), ...(seasonal && balloons > 0 ? { first_balloon_due: firstBalloonDue } : {}) };

  const compliance = generalUnit ? proposalCompliance(generalUnit, generalPolicy, { salePrice, downPayment: down, downPaymentInstallments: downCount, installments: months, balloonTotal: balloons, entryBaseAmount: commercialQuote?.entry_base_amount, baseAmount: commercialQuote?.entry_discount_version ? price : undefined }) : { requiresApproval: false, reasons: [] };

  function resetPlan(code: ProposalPlanCode, selectedPolicy = basePolicy) {
    const effective = getProposalPlanPolicy(selectedPolicy, code);
    const config = getProposalPlanConfig(selectedPolicy, code);
    setDownPercent(Number(effective?.min_down_payment_pct ?? 0.1) * 100);
    setDownCount(code === "investidor" ? effective?.max_down_payment_installments || 6 : 1);
    setMonths(code === "safra" || code === "a_vista" ? 0 : effective?.max_installments || 120);
    setWithBalloons(code === "safra");
    setBalloonPercent(Number(effective?.balloon_limit_pct ?? 0.4) * 100);
    setBalloonCount(code === "safra" ? Number(config?.max_balloon_count || 4) : 4);
    setConstructionCount(Number(config?.max_construction_installments || 24));
    setMethod("price"); setDownDueOverride(null); setFirstDueOverride(null);
    setConstructionDueOverride(null); setBalloonDueOverride(null); setError("");
  }

  function changeUnit(id: string, selectedLeadId = leadId) {
    const selected = loaded.units.find(row => row.id === id);
    setUnitId(id); setPrice(Number(selected?.list_price || 0));
    resetPlan(commercialPlan, findPolicy(loaded, selectedLeadId, selected?.project_id, selected?.block_code));
  }

  function changePlan(code: ProposalPlanCode) {
    setCommercialPlan(code); resetPlan(code);
  }

  function applySmartAlternative(option: SmartPaymentAlternative) {
    setPrice(Number(unit?.list_price || 0));
    setCommercialPlan(option.commercialPlan);
    setDownPercent(option.downPercent); setDownCount(option.downCount); setMonths(option.months);
    setWithBalloons(option.balloonCount > 0); setBalloonPercent(option.balloonPercent); setBalloonCount(option.balloonCount);
    setConstructionCount(option.constructionCount || 24); setMethod("price");
    setDownDueOverride(option.input.downDue); setFirstDueOverride(option.input.firstDue);
    setConstructionDueOverride(option.input.constructionFirstDue || null); setBalloonDueOverride(null); setError("");
  }

  function changeMonths(value: number) {
    setMonths(value);
    if (!investor && !seasonal && maximumBalloons(policy, value) === 0) setWithBalloons(false);
  }

  function documentData(): BrokerProposalDocument {
    if (!formRef.current?.reportValidity() || (!corporate && !lead) || !unit || !policy) throw new Error("Selecione lead, lote e preencha as condições.");
    if (!validAmounts || !validTerm || !validSchedule || price > 1e9 || !Number.isInteger(downCount) || downCount < 1 || downCount > maxDownCount || !Number.isInteger(balloonCount) || balloonCount < 0 || plan.some(row => !Number.isFinite(row.amount) || row.amount < 0 || row.amount > 1e12)) throw new Error("Revise os valores, as datas e os prazos das etapas do plano selecionado.");
    return { commercial_plan: commercialPlan, plan_terms: planTerms, customer_name: lead?.person_name || String(new FormData(formRef.current!).get("customer_name") || ""), project_name: loaded.data.projects.find(row => row.id === unit.project_id)?.name || "", unit_code: unit.unit_code, area: unit.area, sale_price: salePrice, down_payment: down, balloon_total: balloons, monthly_interest_rate: monthlyRate, indexer: policy.indexer, amortization_method: method, payment_plan: plan, conditions_text: conditions };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (submitting.current) return;
    setError("");
    try {
      documentData();
      if (!unit || !policy) return;
      if (sales) {
        submitting.current = true; setBusy(true);
        await saveGeneralProposal(loaded.data, sales, { unitId, leadId, constructionStartRule, financingStartRule, scheduleReferenceDate, policyId: basePolicy!.id, commercialPlan, commercialQuote, price: salePrice, down, downCount, downFirstDue: downDue, months, balloons, balloonCount, firstDue, method, plan, constructionCount: investor ? constructionCount : undefined, constructionFirstDue: investor ? constructionFirstDue : undefined, firstBalloonDue: seasonal && balloons > 0 ? firstBalloonDue : undefined }, new FormData(event.currentTarget));
        await done("Proposta registrada."); close(); return;
      }
      if (!lead) return;
      submitting.current = true; setBusy(true);
      const terms = { commercial_plan: commercialPlan, policy_id: basePolicy!.id, sale_price: salePrice, down_payment: down, down_count: downCount, months, monthly_rate: monthlyRate, amortization_method: method, balloon_total: balloons, ...planTerms, conditions };
      const key = JSON.stringify([lead.id, unit.id, terms]);
      if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
      const result = await getSupabase()!.rpc("submit_broker_proposal", { p_record_id: lead.id, p_unit_id: unit.id, p_request_id: request.current.id, p_terms: terms });
      if (result.error) throw result.error;
      await done(`Proposta ${result.data.number} encaminhada para aprovação. O lote está reservado e vinculado à proposta.`); close();
    } catch (cause) { setError(cause instanceof Error ? cause.message : (cause as { message?: string })?.message || "Não foi possível encaminhar a proposta."); }
    finally { submitting.current = false; setBusy(false); }
  }

  return <div className={embedded ? undefined : "modal-backdrop"}><form ref={formRef} className={embedded ? `${styles.detail} ${styles.proposalEmbedded}` : `modal large ${styles.detail} ${styles.proposalModal}`} role={embedded ? undefined : "dialog"} aria-modal={embedded ? undefined : true} aria-labelledby="broker-proposal-title" onSubmit={submit}>
    {!embedded && <button type="button" className="modal-close" disabled={busy} onClick={close} aria-label="Fechar proposta">×</button>}
    <header><small>{corporate ? "PROPOSTA COMERCIAL" : "PROPOSTA E RESERVA"}</small><h2 id="broker-proposal-title">Monte a proposta com o cliente</h2><p>Escolha o plano mais adequado ao cliente e simule as condições para o mesmo lote.</p></header>
    <fieldset disabled={busy} className={styles.planSelection}>
      <legend>1. Modalidade de pagamento</legend>
      <p>A escolha carrega os campos e as condições do plano. Você pode trocar a modalidade mantendo o cliente e o lote.</p>
      <div className={styles.planOptions} role="radiogroup" aria-label="Modalidade de pagamento">
        {proposalPlans.map(option => {
          const available = basePolicy ? Boolean(getProposalPlanPolicy(basePolicy, option.id)) : loaded.commerce.policies.some(candidate => Boolean(getProposalPlanPolicy(candidate, option.id)));
          const optionConfig = getProposalPlanConfig(basePolicy, option.id);
          const offer = pricingRequired && optionConfig ? option.id === "a_vista" ? `${percentLabel(Number(optionConfig.discount_pct || 0))} de desconto` : option.id === "safra" ? `Até ${percentLabel(Number(optionConfig.max_discount_pct || 0))} de desconto` : option.id === "investidor" ? `Até ${percentLabel(Number(optionConfig.construction_discount_max_pct || 0))} de desconto nas obras` : `Até ${basePolicy?.max_installments} parcelas` : null;
          return <label key={option.id} data-selected={commercialPlan === option.id} data-disabled={!available}>
            <input type="radio" name="commercial_plan" value={option.id} checked={commercialPlan === option.id} disabled={!available} onChange={() => changePlan(option.id)} />
            <span><strong>{option.title}</strong><small>{option.description}</small>{available && offer && <em>{offer}</em>}{commercialPlan === option.id && <em>Plano selecionado</em>}{!available && <em>Não habilitado para este atendimento</em>}</span>
          </label>;
        })}
      </div>
    </fieldset>
    <div className={styles.proposalLayout}>
      <div className={styles.proposalFields}>
        <fieldset disabled={busy} className={styles.proposalSection}>
          <legend>2. Lead e lote</legend>
          <div className={styles.formGrid}>
            {corporate ? <>
              <label>Empreendimento<select value={projectId} onChange={e => { setProjectId(e.target.value); setLeadId(""); changeUnit(""); }}><option value="">Selecione</option>{loaded.data.projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
              <label>Lead / comprador<select value={leadId} onChange={e => { setLeadId(e.target.value); changeUnit(unitId, e.target.value); }}><option value="">Proposta avulsa</option>{loaded.crm.records.map(row => <option key={row.id} value={row.id}>{row.person_name}</option>)}</select></label>
            </> : <BrokerLeadSelect required leads={loaded.crm.records.filter(row => row.record_status === "aberta")} value={leadId} onChange={id => {
              const selectedLead = loaded.crm.records.find(row => row.id === id);
              setLeadId(id); changeUnit(!selectedLead?.project_id || selectedLead.project_id === unit?.project_id ? unitId : "", id);
            }} />}
            <label>Lote disponível<select required value={unitId} onChange={e => changeUnit(e.target.value)}><option value="">Selecione o lote</option>{loaded.units.filter(row => corporate ? row.project_id === projectId : !lead?.project_id || row.project_id === lead.project_id).map(row => <option key={row.id} value={row.id}>{row.unit_code} · {row.area} m² · {money.format(row.list_price)}</option>)}</select></label>
            {corporate && <div key={leadId} className={styles.formGrid}>
              <label>Nome do cliente<input name="customer_name" required defaultValue={lead?.person_name || ""} readOnly={Boolean(lead)} /></label>
              <label>CPF / CNPJ<input name="customer_document" defaultValue={lead?.cpf_cnpj || ""} /></label>
              <label>E-mail<input name="customer_email" type="email" defaultValue={lead?.email || ""} /></label>
              <label>WhatsApp<input name="customer_phone" defaultValue={lead?.phone || ""} /></label>
            </div>}
          </div>
          {unit && <div className={styles.lotSummary}><strong>{unit.unit_code} · {unit.area} m²</strong><span>{money.format(Number(unit.price_per_sqm || unit.list_price / unit.area))}/m²</span><span>Valor de tabela: {money.format(unit.list_price)}</span></div>}
          {Boolean(basePolicy?.parameters?.applied_block_interest_rate) && <p>Condição da quadra {unit?.block_code}: juros de {percentLabel(Number(basePolicy?.monthly_interest_rate))} ao mês no saldo financiado.</p>}
          <label className={styles.proposalLabel}>{pricingRequired ? "Valor base (antes do desconto do plano)" : "Valor proposto"}<CurrencyInput name={pricingRequired ? "base_amount" : "sale_price"} value={price} onValueChange={setPrice} /></label>
          {commercialQuote && <div className={styles.priceBreakdown} aria-live="polite">
            <span>{entryDiscountEnabled ? "Desconto total das etapas" : investor ? "Desconto aplicado somente às obras" : "Desconto automático do plano"}<strong data-testid="plan-discount">{money.format(commercialQuote.discount_amount)}</strong></span>
            <span>Valor após o desconto<strong data-testid="net-sale-price">{money.format(salePrice)}</strong></span>
            <small>O desconto é aplicado uma única vez. Alterações no valor base continuam sujeitas à política de aprovação.</small>
          </div>}
        </fieldset>

        <SmartPaymentAssistant key={`${unitId}:${leadId}:${basePolicy?.id || ""}`} policy={basePolicy} baseAmount={Number(unit?.list_price || 0)} date={today()}
          disabled={busy || !unit || !basePolicy} onApply={applySmartAlternative} />

        {cash ? <fieldset disabled={busy || !policy} className={styles.proposalSection}>
          <legend>3. Pagamento único</legend>
          <p>Quitação integral com {percentLabel(commercialQuote?.discount_rate || 0)} de desconto sobre o valor base, sem juros e sem parcelas futuras.</p>
          <div className={styles.calculatedBox}><span>Valor a pagar: <strong data-testid="cash-amount">{money.format(salePrice)}</strong></span><span>Economia: <strong>{money.format(commercialQuote?.discount_amount || 0)}</strong></span></div>
        </fieldset> : <fieldset disabled={busy || !policy} className={styles.proposalSection}>
          <legend>3. Entrada em percentual</legend>
          <p>{entryDiscountEnabled ? `Entrada calculada sobre o valor base, sem juros. Desconto de até ${percentLabel(Number(configuration?.entry_discount_max_pct || 0))} em 1x, reduzido proporcionalmente até zero em ${configuration?.entry_discount_max_installments}x.` : investor ? "A entrada é calculada sobre o valor base, sem juros. O desconto nas obras não altera esta etapa." : seasonal ? "Entrada à vista, calculada sobre o valor após o desconto. Todo o saldo será distribuído nos balões anuais, sem juros." : "O percentual permanece fixo quando você ajusta o valor da proposta."}</p>
          <div className={styles.formGrid}>
            <label>Entrada (%)<input required type="number" inputMode="decimal" min={minDownPercent} max={investor ? minDownPercent : seasonal && pricingRequired ? 99.99 : 100} readOnly={investor} step="0.01" value={downPercentDraft} onChange={e => setDownPercent(e.target.value)} /><small>{investor ? "Percentual do plano: " : "Mínimo: "}{percentLabel(minDownPercent / 100)}</small></label>
            {!seasonal && <label>Parcelas da entrada<select value={downCount} onChange={e => { setDownCount(Number(e.target.value)); setDownDueOverride(null); setFirstDueOverride(null); }}>{Array.from({ length: maxDownCount }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n === 1 ? "À vista" : `${n} vezes`}{entryDiscountEnabled ? ` · ${percentLabel(Number(configuration?.entry_discount_max_pct || 0) * Math.max(0, Number(configuration?.entry_discount_max_installments) - n) / (Number(configuration?.entry_discount_max_installments) - 1))} de desconto` : ""}</option>)}</select><small>{downRate ? `${percentLabel(downRate)} a.m. na entrada` : "Sem juros na entrada"}</small></label>}
          </div>
          {commercialQuote?.entry_discount_version === 1 && <div className={styles.priceBreakdown} aria-live="polite"><span>Entrada antes do desconto<strong data-testid="entry-base">{money.format(commercialQuote.entry_base_amount || 0)}</strong></span><span>Desconto na entrada · {percentLabel(commercialQuote.entry_discount_rate || 0)}<strong data-testid="entry-discount">− {money.format(commercialQuote.entry_discount_amount || 0)}</strong></span><small>O desconto reduz o valor da venda e não é transferido para o saldo financiado.</small></div>}
          <div className={styles.calculatedBox}><span>{entryDiscountEnabled ? "Entrada a pagar" : "Entrada"}: <strong data-testid="entry-total">{money.format(down)}</strong></span>{seasonal ? <span>{down > 0 ? "À vista · sem juros" : "Sem entrada, conforme a política comercial"}</span> : <span>{downCount} × <strong>{money.format(entryRows[0]?.amount || 0)}</strong>{downRate ? " com juros" : " sem juros"}</span>}</div>
          {!seasonal && <p className={styles.proposalHint}>Entrada parcelada: primeiro vencimento sugerido para o próximo mês.</p>}
        </fieldset>}

        {investor && <fieldset disabled={busy || !policy} className={styles.proposalSection}>
          <legend>4. Pagamento durante as obras</legend>
          <p>{percentLabel(Number(configuration?.construction_pct || 0))} do valor base, sem juros. Esta etapa tem seu próprio cronograma.{pricingRequired ? ` Desconto de até ${percentLabel(Number(configuration?.construction_discount_max_pct || 0))} em uma parcela, reduzido proporcionalmente até zero em ${maxConstructionCount} parcelas.` : ""}</p>
          <div className={styles.formGrid}>
            <label>Parcelas durante as obras<select value={constructionCount} onChange={e => { setConstructionCount(Number(e.target.value)); setFirstDueOverride(null); if (Number(e.target.value) !== maxConstructionCount) setWithBalloons(false); }}>{Array.from({ length: maxConstructionCount }, (_, i) => i + 1).map(count => <option key={count} value={count}>{count === 1 ? "1 parcela" : count + " parcelas"}</option>)}</select></label>
            <label>Primeiro vencimento das obras<input required type="date" min={minimumConstructionDue} value={constructionFirstDue} onChange={e => { setConstructionDueOverride(e.target.value); setFirstDueOverride(null); }} /></label>
          </div>
          {commercialQuote && <p className={styles.proposalHint}>Desconto nas obras: <strong data-testid="construction-discount">{percentLabel(commercialQuote.construction_discount_rate)} · {money.format(commercialQuote.construction_discount_amount)}</strong>. A entrada e o principal do saldo financiado permanecem calculados sobre o valor base.</p>}
          <div className={styles.calculatedBox}><span>Total das obras: <strong data-testid="construction-total">{money.format(constructionTotal)}</strong></span><span>{constructionCount} × <strong>{money.format(constructionRows[0]?.amount || 0)}</strong>{withBalloons ? " + balões" : " sem juros"}</span></div>
          <p className={styles.proposalHint}>{sequentialConstruction ? "Etapas em sequência: primeiro a entrada, depois as parcelas de obras e, por último, o saldo financiado. As obras começam no mês seguinte à última entrada." : "Entrada e obras podem ter vencimentos no mesmo período. Confira a soma de cada mês no cronograma antes de apresentar a proposta."}</p>
        </fieldset>}

        {!seasonal && !cash && <fieldset disabled={busy || !policy} className={styles.proposalSection}>
          <legend>{investor ? "5. Financiamento do saldo" : "4. Parcelamento e amortização"}</legend>
          <div className={styles.formGrid}>
            <label>{investor ? "Parcelas do saldo" : "Parcelas mensais"}{investor ? <select value={months} onChange={e => changeMonths(Number(e.target.value))}>{allowedTerms.map(term => <option key={term} value={term}>{term} vezes</option>)}</select> : <input required type="number" min={1} max={policy?.max_installments || 180} step={1} value={months} onChange={e => changeMonths(Number(e.target.value))} />}</label>
            <div className={styles.automaticRate}><span>Juros automáticos</span><strong data-testid="monthly-rate">{validTerm ? percentLabel(monthlyRate) : "—"} <small>ao mês</small></strong><span>Definidos pelo prazo e pela política vigente.</span></div>
          </div>
          <div className={styles.termOptions}>{policy && interestTiers(policy).filter(tier => tier.max_installments <= policy.max_installments).map(tier => <button type="button" key={tier.max_installments} aria-pressed={months === tier.max_installments} onClick={() => changeMonths(tier.max_installments)}>{tier.max_installments}x · {percentLabel(tier.monthly_interest_rate)} a.m.</button>)}</div>
          <p className={styles.proposalHint}><strong>Índice de correção monetária: {proposalCorrectionDescription(policy?.indexer)}</strong></p>
          <div className={styles.methodOptions} role="radiogroup" aria-label="Sistema de amortização">
            <label data-selected={method === "price"}><input type="radio" name="amortization_method" value="price" checked={method === "price"} onChange={() => setMethod("price")} /><span><strong>Tabela Price</strong><small>Mensais constantes antes da correção pelo indexador.</small></span></label>
            {commercialPlan === "flex" && <label data-selected={method === "sacoc"}><input type="radio" name="amortization_method" value="sacoc" checked={method === "sacoc"} onChange={() => setMethod("sacoc")} /><span><strong>SACOC · Gradiente</strong><small>Mensais crescentes, com juros compostos sobre cada cota.</small></span></label>}
          </div>
        </fieldset>}

        {!cash && <fieldset disabled={busy || !policy} className={styles.proposalSection}>
          <legend>{investor ? "6. Balões durante as obras" : seasonal ? "4. Pagamentos anuais na safra" : "5. Balões anuais"}</legend>
          {seasonal ? <>
            <p>O saldo após a entrada é dividido em até {maxSafraBalloons} balões anuais, sem juros e sem parcelas mensais.</p>
            {commercialQuote && <p className={styles.proposalHint}>Desconto com {balloonCount} {balloonCount === 1 ? "balão" : "balões"}: <strong>{percentLabel(commercialQuote.discount_rate)} · {money.format(commercialQuote.discount_amount)}</strong>. O desconto diminui proporcionalmente de 1 a {maxSafraBalloons} balões.</p>}
            <div className={styles.formGrid}>
              <label>Quantidade de balões<select value={balloonCount} disabled={balloons === 0} onChange={e => setBalloonCount(Number(e.target.value))}>{balloons === 0 ? <option value={0}>Sem saldo após a entrada</option> : Array.from({ length: Math.max(0, Math.min(maxSafraBalloons, 4)) }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n} {n === 1 ? "balão anual" : "balões anuais"}</option>)}</select></label>
              <label>Primeiro vencimento da safra<input type="date" required={balloons > 0} disabled={balloons === 0} min={suggestedFirstDue || today()} value={firstBalloonDue} onChange={e => setBalloonDueOverride(e.target.value)} /><small>Os próximos vencimentos ocorrem a cada 12 meses, na data escolhida.</small></label>
            </div>
            <p className={styles.proposalHint}><strong>Índice de correção monetária: {proposalCorrectionDescription(policy?.indexer)}</strong></p>
          </> : <>
            <label className={styles.balloonToggle}><input type="checkbox" checked={withBalloons} disabled={maxBalloonCount === 0 && !withBalloons} onChange={e => setWithBalloons(e.target.checked)} />{investor ? "Distribuir parte das obras em balões" : "Incluir balões na proposta"}</label>
            <p>{investor ? investorBalloonCount + " balões de " + money.format(investorBalloonAmount) + ", dentro dos " + percentLabel(Number(configuration?.construction_pct || 0)) + " das obras. O saldo financiado permanece separado." : "Até " + percentLabel(maxBalloonPercent / 100) + " do valor do lote no total, em até " + Number(policy?.parameters?.annual_balloon_max_count ?? 4) + " balões. Esse valor é retirado do saldo das mensais."}</p>
            {maxBalloonCount === 0 && <p className={styles.proposalHint}>{investor ? "Disponível com obras em " + maxConstructionCount + " parcelas, desde que o valor desta etapa comporte os balões." : "Disponível para prazos a partir de " + (policy?.balloon_frequency_months || 12) + " meses."}</p>}
          </>}
          {(seasonal || withBalloons) && <>
            {!investor && !seasonal && <div className={styles.formGrid}>
              <label>Percentual total em balões (%)<input required type="number" inputMode="decimal" min={0.01} max={maxBalloonPercent} step="0.01" value={balloonPercentDraft} onChange={e => setBalloonPercent(e.target.value)} /></label>
              <label>Quantidade de balões<select value={balloonCount} onChange={e => setBalloonCount(Number(e.target.value))}>{Array.from({ length: maxBalloonCount }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n} {n === 1 ? "balão" : "balões"}</option>)}</select></label>
            </div>}
            <div className={styles.calculatedBox}><span>{interestOnBalloons ? "Principal nos balões" : "Total em balões"}: <strong data-testid="balloon-total">{money.format(balloons)}</strong></span>{interestOnBalloons ? <><span>Juros dos balões: <strong data-testid="balloon-interest">{money.format(balloonInterest)}</strong></span><span>Total com juros: <strong>{money.format(balloonPayments)}</strong></span></> : <span>{balloonCount} × aproximadamente <strong>{money.format(balloonRows[0]?.amount || 0)}</strong></span>}</div>
            {interestOnBalloons && <p className={styles.proposalHint}>Cada balão acumula juros compostos de <strong>{percentLabel(monthlyRate)} ao mês</strong>, a mesma taxa das mensais, pelo seu prazo no financiamento. Os valores abaixo incluem esses juros e ainda receberão a correção por {policy?.indexer || "indexador"} prevista no contrato.</p>}
            <ul className={styles.balloonList}>{balloonRows.map((row, i) => <li key={row.installment_number}><span>{i + 1}º balão · {dateLabel(row.due_date)}</span><strong>{money.format(row.amount)}</strong></li>)}</ul>
          </>}
        </fieldset>}

        <fieldset disabled={busy || !policy} className={styles.proposalSection}>
          <legend>{cash ? "4. Vencimento e observações" : investor ? "7. Vencimentos e observações" : seasonal ? "5. Vencimentos e observações" : "6. Vencimentos e observações"}</legend>
          <div className={styles.formGrid}>
            <label>{cash ? "Data do pagamento à vista" : seasonal && down === 0 ? "Data de referência da proposta" : "Primeiro vencimento da entrada"}<input required type="date" min={today()} value={downDue} onChange={e => { setDownDueOverride(e.target.value); setFirstDueOverride(null); }} /></label>
            {!seasonal && !cash && <label>{investor ? "Primeiro vencimento do saldo" : "Primeiro vencimento mensal"}<input required type="date" min={suggestedFirstDue || today()} value={firstDue} readOnly={parallelFlex} onChange={e => setFirstDueOverride(e.target.value)} /></label>}
          </div>
          <p className={styles.proposalHint}>{cash ? "A proposta prevê a quitação integral em um único pagamento na data combinada, sujeita à aprovação." : investor ? sequentialConstruction ? "A primeira parcela de obras vence no mês seguinte à última entrada. O saldo financiado começa no mês seguinte à última parcela de obras." : "O saldo começa no mês seguinte ao fim da entrada e da etapa de obras." : seasonal ? "Escolha o primeiro vencimento anual a partir do mês seguinte à entrada ou à data de referência da proposta." : parallelFlex ? "No Flex, a primeira mensal vence 30 dias após a data da proposta, independentemente das parcelas da entrada. Entrada parcelada e mensais são pagas em paralelo." : "As mensais começam no mês seguinte à última entrada."}{Number(policy?.grace_months) > 0 ? ` Carência adicional de ${policy?.grace_months} meses.` : ""}</p>
          {(downDueOverride !== null || firstDueOverride !== null || constructionDueOverride !== null || balloonDueOverride !== null) && <button type="button" onClick={() => { setDownDueOverride(null); setFirstDueOverride(null); setConstructionDueOverride(null); setBalloonDueOverride(null); }}>Restaurar datas sugeridas</button>}
          <label className={styles.proposalLabel}>Observações para a Diretoria<textarea name="conditions_text" maxLength={4000} rows={3} placeholder="Informações relevantes para a análise da proposta" value={conditions} onChange={e => setConditions(e.target.value)} /></label>
        </fieldset>
      </div>

      <aside className={styles.proposalSummary} aria-label="Resumo da simulação">
        <small>SIMULAÇÃO EM TEMPO REAL</small><h3>Resumo da proposta</h3>
        <span className={styles.selectedPlanBadge} data-testid="selected-plan">{proposalPlanLabel(commercialPlan)}</span>
        <p>{unit ? `${unit.unit_code} · ${unit.area} m²` : "Selecione um lote para simular"}</p>
        {investor && <div className={styles.constructionHighlight}><span>Durante as obras</span><strong data-testid="construction-monthly">{validAmounts && validTerm ? money.format(constructionRows[0]?.amount || 0) : "—"}</strong><small>{constructionCount} {constructionCount === 1 ? "parcela" : "parcelas"} sem juros{withBalloons ? " + " + balloonCount + " balões" : ""}</small></div>}
        {cash ? <div className={styles.monthlyHighlight}><span>Pagamento à vista</span><strong data-testid="cash-summary">{validAmounts && validTerm ? money.format(salePrice) : "—"}</strong><small>{percentLabel(commercialQuote?.discount_rate || 0)} de desconto · pagamento único</small></div>
          : seasonal ? <div className={styles.monthlyHighlight}><span>{balloons > 0 ? "Balão anual" : "Pagamento na entrada"}</span><strong data-testid="annual-balloon">{validAmounts && validTerm && validSchedule ? money.format(balloonRows[0]?.amount ?? down) : "—"}</strong><small>{balloons > 0 ? `${balloonCount} ${balloonCount === 1 ? "pagamento anual" : "pagamentos anuais"} · sem juros` : "Quitação integral na entrada"}</small><span>Sem parcelas mensais</span></div>
          : <div className={styles.monthlyHighlight}><span>{investor ? "Mensal do saldo após as obras" : "Primeira mensal"}</span><strong data-testid="first-monthly">{validAmounts && validTerm ? money.format(monthlyRows[0]?.amount || 0) : "—"}</strong><small>{months} mensais · {methodLabels[method]}</small>{(investor || parallelFlex) && <small>Primeiro vencimento: {dateLabel(monthlyRows[0]?.due_date || "")}</small>}{method === "sacoc" && <span>Última: {validAmounts && validTerm ? money.format(monthlyRows.at(-1)?.amount || 0) : "—"}</span>}</div>}
        {parallelFlex && firstOverlap && validAmounts && validTerm && validSchedule && <div className={styles.constructionHighlight} data-testid="flex-overlap"><span>Total em {firstOverlap[0].split("-").reverse().join("/")}</span><strong>{money.format(firstOverlap[1].total)}</strong><small>Entrada: {money.format(firstOverlap[1].entrada)} + mensal: {money.format(firstOverlap[1].mensal)}{firstOverlap[1].balao > 0 ? ` + balão: ${money.format(firstOverlap[1].balao)}` : ""}. Valores antes da correção monetária.</small></div>}
        <dl>
          <div><dt>{commercialQuote ? "Valor base" : "Valor do lote"}</dt><dd>{money.format(price)}</dd></div>
          {commercialQuote && <>{entryDiscountEnabled ? <><div><dt>Desconto na entrada · {percentLabel(commercialQuote.entry_discount_rate || 0)}</dt><dd>− {money.format(commercialQuote.entry_discount_amount || 0)}</dd></div>{investor && <div><dt>Desconto nas obras · {percentLabel(commercialQuote.construction_discount_rate)}</dt><dd>− {money.format(commercialQuote.construction_discount_amount)}</dd></div>}</> : <div><dt>{investor ? "Desconto nas obras" : "Desconto do plano"} · {percentLabel(investor ? commercialQuote.construction_discount_rate : commercialQuote.discount_rate)}</dt><dd>− {money.format(commercialQuote.discount_amount)}</dd></div>}<div><dt>Valor após os descontos</dt><dd>{money.format(salePrice)}</dd></div></>}
          {!cash && <><div><dt>{entryDiscountEnabled ? "Entrada após o desconto" : "Entrada · " + (validDownDraft ? percentLabel(downPercent / 100) : "—")}</dt><dd>{validDownDraft ? money.format(down) : "—"}</dd></div>
            {investor && <div><dt>Obras{commercialQuote?.construction_discount_amount ? " após o desconto" : " · " + percentLabel(Number(configuration?.construction_pct || 0))}</dt><dd>{money.format(constructionTotal)}</dd></div>}
            <div><dt>{investor ? "Balões incluídos nas obras" : seasonal ? "Saldo nos balões da safra" : "Principal dos balões"}</dt><dd>{money.format(balloons)}</dd></div>
            {interestOnBalloons && withBalloons && <><div><dt>Juros dos balões</dt><dd>{money.format(balloonInterest)}</dd></div><div><dt>Balões com juros</dt><dd>{money.format(balloonPayments)}</dd></div></>}
            {!seasonal && <div><dt>{investor ? "Saldo a financiar" : "Saldo das mensais"}</dt><dd data-testid="monthly-principal">{validAmounts && validTerm ? money.format(principal) : "—"}</dd></div>}
          </>}
          <div><dt>{seasonal || cash ? "Juros do plano" : "Juros das mensais"}</dt><dd>{seasonal || cash ? "Sem juros" : `${percentLabel(monthlyRate)} a.m.`}</dd></div>
          <div><dt>{cash ? "Total a pagar" : seasonal ? "Total sem correção monetária" : "Total do fluxo com juros"}</dt><dd>{validAmounts && validTerm ? money.format(total) : "—"}</dd></div>
        </dl>
        {seasonal && balloonRows[0] && <p className={styles.proposalHint}>Primeiro pagamento da safra: <strong>{dateLabel(balloonRows[0].due_date)}</strong> · {money.format(balloonRows[0].amount)}.</p>}
        <p className={styles.proposalHint}>{cash ? "Pagamento único, sem juros e sem correção monetária no cronograma." : `Estimativa sem correção futura por ${policy?.indexer || "indexador"}. ${investor ? "Entrada e obras sem juros; juros aplicados ao saldo financiado." : seasonal ? "Entrada à vista e balões anuais sem juros." : parallelFlex ? "Mensais iniciadas em 30 dias, em paralelo à entrada parcelada. Os balões usam a mesma taxa de juros das mensais." : interestOnBalloons ? "Mensais e balões usam a mesma taxa de juros. Eventual carência apenas adia vencimentos." : "Balões nominais. Eventual carência apenas adia vencimentos."}`}</p>
        {!validAmounts && price > 0 && <p className="feedback error" role="alert">{seasonal && pricingRequired && downPercent >= 100 ? "Para quitar 100% em um único pagamento, selecione Pagamento à vista. O Safra exige saldo em pelo menos um balão anual." : "Preencha os percentuais e confira os valores: entrada e balões devem respeitar os limites do plano."}</p>}
        {validAmounts && validTerm && !validSchedule && <p className="feedback error" role="alert">Confira os vencimentos e os valores das etapas. O cronograma precisa respeitar o período do plano.</p>}
        {policy && <><hr /><strong>{policy.name}</strong>{corporate ? <p className={styles.proposalHint}>{compliance.requiresApproval ? "Aprovação necessária" : "Dentro da política comercial"}</p> : <p className={styles.proposalHint}>Ao encaminhar, o lote fica reservado por {policy.reservation_validity_hours} horas. A proposta depende da aprovação da Diretoria.</p>}</>}
        {compliance.reasons.length > 0 && <p className="feedback error">{compliance.reasons.join(" · ")}</p>}
        {corporate && lead && !(lead.cpf_cnpj && lead.marital_status && lead.street && lead.city && lead.state) && <p className="feedback">Complete CPF, estado civil e endereço do comprador antes da geração do contrato.</p>}
      </aside>
    </div>

    {policy && validAmounts && validTerm && validSchedule && <details className={styles.paymentSchedule}><summary>Ver cronograma completo de pagamentos ({plan.length} {plan.length === 1 ? "pagamento" : "pagamentos"})</summary><div><table><thead><tr><th>Tipo</th><th>Vencimento</th><th>Valor</th></tr></thead><tbody>{[...plan].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.installment_number - b.installment_number).map(row => <tr key={row.installment_number}><td>{cash ? "Pagamento à vista" : row.installment_type === "balao" ? investor ? "Balão das obras" : seasonal ? "Safra" : "Balão anual" : row.installment_type === "mensal" && investor ? "Saldo financiado" : rowLabels[row.installment_type]}</td><td>{dateLabel(row.due_date)}</td><td>{money.format(row.amount)}</td></tr>)}</tbody></table></div></details>}
    {(investor || parallelFlex) && policy && validAmounts && validTerm && validSchedule && <details className={styles.paymentSchedule}><summary>Conferir o total a pagar em cada mês</summary><div><table><thead><tr><th>Mês</th><th>Entrada</th>{investor && <th>Obras</th>}<th>Mensal</th><th>Balões</th><th>Total no mês</th></tr></thead><tbody>{monthlyTotals.map(([month, amounts]) => <tr key={month}><td>{month.split("-").reverse().join("/")}</td><td>{money.format(amounts.entrada)}</td>{investor && <td>{money.format(amounts.reforco)}</td>}<td>{money.format(amounts.mensal)}</td><td>{money.format(amounts.balao)}</td><td>{money.format(amounts.total)}</td></tr>)}</tbody></table></div></details>}
    {unit && !policy && <p role="alert">Este plano não está habilitado na política comercial deste atendimento. Selecione outra modalidade ou solicite a configuração à Diretoria.</p>}
    {error && <p className="feedback error" role="alert">{error}</p>}
    <section className={styles.proposalConference}><h3>Conferir com o cliente</h3><p>O PDF e o envio para conferência não reservam o lote e não representam aprovação.</p><BrokerPdfActions loaded={loaded} leadId={leadId} getDocument={documentData} disabled={busy || (!corporate && !lead) || !unit || !policy || !validAmounts || !validTerm || !validSchedule} /></section>
    <footer className={styles.actions}>{!embedded && <button type="button" disabled={busy} onClick={close}>Cancelar</button>}<button className="primary" disabled={busy || !policy || !unit || (!corporate && !lead) || !validAmounts || !validTerm || !validSchedule}>{busy ? "Encaminhando…" : corporate ? "Submeter proposta" : "Encaminhar proposta e reservar lote"}</button></footer>
  </form></div>;
}
