import { methodLabels } from "./broker-payment-plan";

export type SavedPaymentSummary = {
  commercial_plan?: string | null; installments_count?: unknown; monthly_interest_rate?: unknown;
  amortization_method?: unknown; balloon_total?: unknown; sale_price?: unknown; down_payment?: unknown;
  list_price?: unknown; discount_amount?: unknown;
  plan_terms?: Record<string, unknown> | null;
  payment_plan?: ReadonlyArray<{ installment_type?: unknown; type?: unknown; amount?: unknown; principal_amount?: unknown; interest_amount?: unknown; due_date?: unknown }>;
};

export type SavedProposalPricing = {
  calculation_version: 2; commercial_plan: string; base_amount: number; discount_rate: number;
  discount_amount: number; net_amount: number; construction_base_amount: number;
  construction_discount_rate: number; construction_discount_amount: number; construction_net_amount: number;
  entry_discount_version?: 1; entry_base_pct?: number; entry_base_amount?: number; entry_installments?: number;
  entry_discount_rate?: number; entry_discount_amount?: number; entry_net_amount?: number;
};

/** Only display discounts recorded by the new calculation; never apply today's rules to old proposals. */
export function savedProposalPricing(proposal: SavedPaymentSummary): SavedProposalPricing | null {
  const value = proposal.plan_terms?.pricing;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const pricing = value as Record<string, unknown>;
  if (Number(pricing.calculation_version) !== 2) return null;
  const fields = ["base_amount", "discount_rate", "discount_amount", "net_amount", "construction_base_amount", "construction_discount_rate", "construction_discount_amount", "construction_net_amount"] as const;
  if (fields.some(field => pricing[field] === null || pricing[field] === undefined || !Number.isFinite(Number(pricing[field])) || Number(pricing[field]) < 0)) return null;
  const entryFields = ["entry_base_pct", "entry_base_amount", "entry_installments", "entry_discount_rate", "entry_discount_amount", "entry_net_amount"] as const;
  const hasEntry = pricing.entry_discount_version === 1 && entryFields.every(field => pricing[field] != null && Number.isFinite(Number(pricing[field])) && Number(pricing[field]) >= 0);
  const entry = hasEntry ? { entry_discount_version: 1, ...Object.fromEntries(entryFields.map(field => [field, Number(pricing[field])])) } : {};
  return { ...entry, calculation_version: 2, commercial_plan: String(pricing.commercial_plan || proposal.commercial_plan || "flex"), ...Object.fromEntries(fields.map(field => [field, Number(pricing[field])])) } as SavedProposalPricing;
}

export function isCashProposal(proposal: SavedPaymentSummary): boolean { return proposal.commercial_plan === "a_vista"; }

export function savedBalloonCharges(proposal: SavedPaymentSummary): { principal: number; interest: number; total: number } | null {
  const balloons = proposal.payment_plan?.filter(row => (row.installment_type ?? row.type) === "balao") ?? [];
  if (!balloons.length || balloons.some(row => row.principal_amount == null || row.interest_amount == null || !Number.isFinite(Number(row.principal_amount)) || !Number.isFinite(Number(row.interest_amount)))) return null;
  return balloons.reduce((sum, row) => ({ principal: sum.principal + Number(row.principal_amount), interest: sum.interest + Number(row.interest_amount), total: sum.total + Number(row.amount || 0) }), { principal: 0, interest: 0, total: 0 });
}

export function proposalFinancingStartDescription(proposal: SavedPaymentSummary): string | null {
  if (proposal.commercial_plan === "investidor" && proposal.plan_terms?.construction_start_rule === "after_entry") {
    const works = proposal.payment_plan?.find(row => (row.installment_type ?? row.type) === "reforco");
    const balance = proposal.payment_plan?.find(row => (row.installment_type ?? row.type) === "mensal");
    if (typeof works?.due_date !== "string" || typeof balance?.due_date !== "string") return null;
    const format = (date: string) => date.split("-").reverse().join("/");
    return `Etapas em sequência: entrada, parcelas de obras e saldo financiado. Primeira parcela de obras em ${format(works.due_date)}, a partir do mês seguinte à última entrada. Primeira mensal do saldo em ${format(balance.due_date)}, após a última parcela de obras.`;
  }
  if (proposal.commercial_plan !== "flex" || proposal.plan_terms?.financing_start_rule !== "proposal_plus_30_days") return null;
  const monthly = proposal.payment_plan?.find(row => (row.installment_type ?? row.type) === "mensal");
  if (!monthly || typeof monthly.due_date !== "string") return null;
  const date = monthly.due_date.split("-").reverse().join("/");
  const month = monthly.due_date.slice(0, 7);
  const total = (proposal.payment_plan ?? []).filter(row => typeof row.due_date === "string" && row.due_date.slice(0, 7) === month).reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  return `Primeira mensal em ${date}, 30 dias após a data da proposta, independentemente das parcelas da entrada. Entrada parcelada e mensais são pagas em paralelo. Total previsto em ${month.split("-").reverse().join("/")}: ${money.format(total)}, antes da correção monetária.`;
}

export function proposalDiscountDescription(proposal: SavedPaymentSummary): string | null {
  const pricing = savedProposalPricing(proposal);
  if (!pricing) return null;
  const percentage = (value: number) => `${(value * 100).toLocaleString("pt-BR", { maximumFractionDigits: 5 })}%`;
  if (pricing.entry_discount_version === 1) {
    const entry = `Desconto de ${percentage(pricing.entry_discount_rate || 0)} aplicado somente à entrada, em ${pricing.entry_installments} parcela(s), sem juros.`;
    const works = proposal.commercial_plan === "investidor" ? ` Desconto de ${percentage(pricing.construction_discount_rate)} aplicado separadamente às obras.` : "";
    return entry + works + " Os descontos reduzem o preço da venda sem aumentar o saldo financiado.";
  }
  if (proposal.commercial_plan === "investidor") return `Desconto de ${percentage(pricing.construction_discount_rate)} aplicado somente à etapa de obras. Entrada e saldo financiado mantêm sua base de cálculo.`;
  if (proposal.commercial_plan === "a_vista") return `Desconto de ${percentage(pricing.discount_rate)} para pagamento único à vista.`;
  if (proposal.commercial_plan === "safra") return `Desconto de ${percentage(pricing.discount_rate)} conforme a quantidade de balões anuais registrada nesta proposta.`;
  return pricing.discount_amount > 0 ? `Desconto registrado: ${percentage(pricing.discount_rate)} do preço-base.` : null;
}

// Read the saved schedule, never infer historical terms from the current policy.
export function isAnnualSafraProposal(proposal: SavedPaymentSummary): boolean {
  if (proposal.commercial_plan !== "safra" || Number(proposal.monthly_interest_rate ?? 0) !== 0) return false;
  if (proposal.installments_count !== undefined && proposal.installments_count !== null) return Number(proposal.installments_count) === 0;
  return Boolean(proposal.payment_plan?.length) && proposal.payment_plan!.every(row => ["entrada", "balao"].includes(String(row.installment_type ?? row.type)));
}

export function savedBalloonCount(proposal: SavedPaymentSummary): number | null {
  const count = proposal.plan_terms?.balloon_count;
  if (count !== undefined && count !== null && Number.isInteger(Number(count)) && Number(count) >= 0) return Number(count);
  if (proposal.payment_plan) return proposal.payment_plan.filter(row => (row.installment_type ?? row.type) === "balao").length;
  if (proposal.balloon_total !== undefined && Number(proposal.balloon_total) === 0) return 0;
  return null;
}

export function savedBalloonTotal(proposal: SavedPaymentSummary): number {
  if (proposal.balloon_total !== undefined && proposal.balloon_total !== null && Number.isFinite(Number(proposal.balloon_total))) return Number(proposal.balloon_total);
  if (proposal.payment_plan) return proposal.payment_plan.reduce((sum, row) => (row.installment_type ?? row.type) === "balao" ? sum + Number(row.amount || 0) : sum, 0);
  const balance = Number(proposal.sale_price) - Number(proposal.down_payment);
  return Number.isFinite(balance) ? Math.max(0, balance) : 0;
}

export function proposalPaymentTermLabel(proposal: SavedPaymentSummary): string {
  if (isCashProposal(proposal)) return "Pagamento único à vista";
  if (!isAnnualSafraProposal(proposal)) return `${proposal.installments_count ?? 0} meses`;
  const count = savedBalloonCount(proposal);
  return count === null ? "Balões anuais" : count === 0 ? "Pagamento na entrada" : `${count} ${count === 1 ? "balão anual" : "balões anuais"}`;
}

export function proposalPaymentMethodLabel(proposal: SavedPaymentSummary): string {
  if (isCashProposal(proposal)) return "Sem juros";
  if (isAnnualSafraProposal(proposal)) return savedBalloonCount(proposal) === 0 ? "Entrada sem juros" : "Entrada e balões sem juros";
  return methodLabels[proposal.amortization_method === "sacoc" ? "sacoc" : "price"];
}

export function proposalInstallmentLabel(type: string, commercialPlan?: string | null): string {
  if (commercialPlan === "a_vista" && type === "entrada") return "À vista";
  if (commercialPlan === "investidor") {
    if (type === "reforco") return "Obras";
    if (type === "mensal") return "Saldo mensal";
    if (type === "balao") return "Balão de obras";
  }
  if (commercialPlan === "safra" && type === "balao") return "Balão de safra";
  return ({ entrada: "Entrada", mensal: "Mensal", balao: "Balão", reforco: "Reforço", taxa: "Taxa" } as Record<string, string>)[type] || type;
}
