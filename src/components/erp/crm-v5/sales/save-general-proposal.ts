import { policyMonthlyRate, maximumBalloons } from "@/lib/commercial-policy";
import { policyForUnit } from "@/lib/unit-commercial-policy";
import { getProposalPlanPolicy, quoteProposalPlan, type ProposalCommercialQuote, type ProposalPlanCode } from "@/lib/proposal-plans";
import { getSupabase } from "@/lib/supabase";
import type { ErpData } from "../../types";
import { buyerSnapshot } from "../buyer-profile";
import type { SalesData } from "./types";
import { proposalCompliance } from "./utils";
import { roundMoney, type AmortizationMethod, type PaymentRow } from "@/lib/broker-payment-plan";

export type GeneralProposalTerms = {
  unitId: string; leadId: string; policyId: string; commercialPlan: ProposalPlanCode;
  price: number; down: number; downCount: number; downFirstDue: string; months: number;
  balloons: number; balloonCount: number; firstDue: string; method: AmortizationMethod;
  plan: PaymentRow[]; constructionTotal?: number; constructionCount?: number;
  constructionFirstDue?: string; firstBalloonDue?: string; constructionStartRule?: "after_entry";
  commercialQuote?: ProposalCommercialQuote;
  financingStartRule?: "proposal_plus_30_days"; scheduleReferenceDate?: string;
};

export async function saveGeneralProposal(data: ErpData, sales: SalesData, terms: GeneralProposalTerms, form: FormData) {
  const { unitId, leadId, price, down, downCount, downFirstDue, months, balloons, balloonCount, method, plan, commercialPlan } = terms;
  const unit = sales.units.find(row => row.id === unitId);
  if (!unit) throw new Error("Selecione a unidade.");
  const basePolicy = policyForUnit(sales.policies.find(row => row.id === terms.policyId && row.project_id === unit.project_id && row.active), unit);
  const policy = getProposalPlanPolicy(basePolicy, commercialPlan);
  const safra = commercialPlan === "safra";
  const cash = commercialPlan === "a_vista";
  const version2 = basePolicy?.parameters?.proposal_calculation_version === 2;
  const quote = version2 ? quoteProposalPlan({ baseAmount: terms.commercialQuote?.base_amount ?? NaN, commercialPlan, policy: basePolicy, balloonCount, constructionCount: terms.constructionCount, downCount, downPaymentPercent: terms.commercialQuote?.entry_base_pct === undefined ? undefined : Number((terms.commercialQuote.entry_base_pct * 100).toFixed(10)) }) : undefined;
  if (version2 && (!quote || terms.commercialQuote?.calculation_version !== 2 || terms.commercialQuote.commercial_plan !== commercialPlan || roundMoney(price) !== quote.net_amount)) {
    throw new Error("O valor líquido não corresponde às condições do plano. Atualize a simulação antes de salvar.");
  }
  if (!policy || !Number.isInteger(months) || (safra || cash ? months !== 0 : months < 1 || months > policy.max_installments)) {
    throw new Error("Plano indisponível ou prazo fora da política comercial.");
  }
  if (commercialPlan !== "flex" && method !== "price") throw new Error("O sistema SACOC está disponível apenas no Plano Flex.");
  if (cash && (downCount !== 1 || roundMoney(down) !== roundMoney(price) || balloons !== 0 || balloonCount !== 0 || plan.length !== 1 || plan[0].installment_type !== "entrada" || roundMoney(plan[0].amount) !== roundMoney(price))) {
    throw new Error("O pagamento à vista deve ter uma única parcela pelo valor líquido, sem juros ou balões.");
  }
  if (safra && version2 && (balloons <= 0 || down >= price || balloonCount < 1)) {
    throw new Error("No Plano Safra, mantenha um saldo em 1 a 4 balões anuais. Para pagar todo o valor de uma vez, selecione Pagamento à vista.");
  }
  if (safra && (roundMoney(balloons) !== roundMoney(price - down) || !Number.isInteger(balloonCount)
    || (balloons > 0 ? balloonCount < 1 || balloonCount > 4 || !terms.firstBalloonDue : balloonCount !== 0)
    || downCount !== 1 || plan.some(row => row.installment_type !== "entrada" && row.installment_type !== "balao"))) {
    throw new Error("No Plano Safra, a entrada é à vista e todo o saldo deve ser pago em até 4 balões anuais, sem juros e sem parcelas mensais.");
  }
  const maxBalloonCount = safra ? 4 : maximumBalloons(policy, months);
  if (balloons > 0 && (!Number.isInteger(balloonCount) || balloonCount < 1 || balloonCount > maxBalloonCount)) {
    throw new Error("Quantidade de balões fora da política comercial.");
  }
  const lead = data.crmRecords.find(row => row.id === leadId);
  const compliance = proposalCompliance(unit, policy, { salePrice: price, downPayment: down, downPaymentInstallments: downCount, installments: months, balloonTotal: balloons, entryBaseAmount: quote?.entry_base_amount, baseAmount: quote?.entry_discount_version ? quote.base_amount : undefined });
  const client = getSupabase();
  if (!client) throw new Error("Supabase indisponível.");
  const planTerms = {
    ...(terms.financingStartRule ? { financing_start_rule: terms.financingStartRule, schedule_reference_date: terms.scheduleReferenceDate } : {}),
    first_due: safra || cash ? null : terms.firstDue,
    down_due: downFirstDue,
    balloon_count: balloonCount,
    ...(quote ? { pricing: quote } : {}),
    ...(commercialPlan === "investidor" ? {
      ...(terms.constructionStartRule ? { construction_start_rule: terms.constructionStartRule } : {}),
      construction_count: terms.constructionCount,
      construction_first_due: terms.constructionFirstDue,
    } : {}),
    ...(commercialPlan === "safra" && balloons > 0 ? { first_balloon_due: terms.firstBalloonDue } : {}),
  };
  const payload = {
    amortization_method: method,
    negotiation_policy_id: policy.id,
    commercial_plan: commercialPlan,
    plan_terms: planTerms,
    organization_id: data.organization.id,
    project_id: unit.project_id,
    unit_id: unit.id,
    crm_record_id: leadId || null,
    contact_id: lead?.contact_id || null,
    customer_name: lead?.person_name || String(form.get("customer_name") || ""),
    customer_document: lead?.cpf_cnpj || String(form.get("customer_document") || "") || null,
    customer_email: lead?.email || String(form.get("customer_email") || "") || null,
    customer_phone: lead?.phone || String(form.get("customer_phone") || "") || null,
    customer_address: { postal_code: lead?.postal_code, street: lead?.street, address_number: lead?.address_number, complement: lead?.complement, neighborhood: lead?.neighborhood, city: lead?.city, state: lead?.state, country: lead?.country },
    customer_profile: buyerSnapshot(lead),
    status: "submetida",
    list_price: Number(unit.list_price),
    sale_price: price,
    down_payment: down,
    down_payment_installments_count: downCount,
    down_payment_first_due_date: downFirstDue,
    installments_count: months,
    monthly_interest_rate: policyMonthlyRate(policy, months),
    indexer: cash ? null : policy.indexer || "IPCA",
    grace_months: Number(policy.grace_months || 0),
    balloon_total: balloons,
    payment_plan: plan,
    conditions_text: String(form.get("conditions_text") || "") || null,
    valid_until: new Date(Date.now() + (policy.proposal_validity_days || 5) * 86400000).toISOString(),
    requires_approval: compliance.requiresApproval,
    created_by: data.session.user.id,
  };
  const inserted = await client.from("crm_proposals").insert(payload).select("*").single();
  if (inserted.error) throw inserted.error;
  const proposal = inserted.data;
  // The trigger validates the selected plan and returns its canonical schedule.
  // Persist those amounts and dates, rather than a possibly stale browser simulation.
  if (!Array.isArray(proposal.payment_plan)) throw new Error("A proposta foi registrada, mas o cronograma não retornou. Atualize a tela antes de continuar.");
  const rows = (proposal.payment_plan as PaymentRow[]).map(row => ({
    organization_id: data.organization.id, proposal_id: proposal.id,
    installment_number: row.installment_number, installment_type: row.installment_type,
    due_date: row.due_date, amount: row.amount, status: "planejada",
  }));
  if (rows.length) {
    const result = await client.from("crm_proposal_installments").insert(rows);
    if (result.error) throw result.error;
  }
  if (compliance.requiresApproval || proposal.approval_status === "pendente") {
    const result = await client.from("crm_proposal_approvals").insert({
      organization_id: data.organization.id, proposal_id: proposal.id,
      requested_by: data.session.user.id, status: "pendente", reason: compliance.reasons.join(" · "),
      snapshot: {
        unit: unit.unit_code, list_price: unit.list_price, sale_price: proposal.sale_price,
        down_payment: proposal.down_payment, down_payment_installments: proposal.down_payment_installments_count,
        installments: proposal.installments_count, balloon_total: proposal.balloon_total,
        commercial_plan: proposal.commercial_plan, plan_terms: proposal.plan_terms,
      },
    });
    if (result.error) throw result.error;
  } else {
    const result = await client.from("crm_proposals").update({ status: "aprovada" }).eq("id", proposal.id);
    if (result.error) throw result.error;
  }
  return proposal;
}
