import { methodLabels } from "./broker-payment-plan";

type SavedPaymentSummary = {
  commercial_plan?: string | null; installments_count?: unknown; monthly_interest_rate?: unknown;
  amortization_method?: unknown; balloon_total?: unknown; sale_price?: unknown; down_payment?: unknown;
  plan_terms?: Record<string, unknown> | null;
  payment_plan?: ReadonlyArray<{ installment_type?: unknown; type?: unknown; amount?: unknown }>;
};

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
  if (!isAnnualSafraProposal(proposal)) return `${proposal.installments_count ?? 0} meses`;
  const count = savedBalloonCount(proposal);
  return count === null ? "Balões anuais" : count === 0 ? "Pagamento na entrada" : `${count} ${count === 1 ? "balão anual" : "balões anuais"}`;
}

export function proposalPaymentMethodLabel(proposal: SavedPaymentSummary): string {
  if (isAnnualSafraProposal(proposal)) return savedBalloonCount(proposal) === 0 ? "Entrada sem juros" : "Entrada e balões sem juros";
  return methodLabels[proposal.amortization_method === "sacoc" ? "sacoc" : "price"];
}

export function proposalInstallmentLabel(type: string, commercialPlan?: string | null): string {
  if (commercialPlan === "investidor") {
    if (type === "reforco") return "Obras";
    if (type === "mensal") return "Saldo mensal";
    if (type === "balao") return "Balão de obras";
  }
  if (commercialPlan === "safra" && type === "balao") return "Balão de safra";
  return ({ entrada: "Entrada", mensal: "Mensal", balao: "Balão", reforco: "Reforço", taxa: "Taxa" } as Record<string, string>)[type] || type;
}
