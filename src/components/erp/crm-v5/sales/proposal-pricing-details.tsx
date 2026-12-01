import { proposalDiscountDescription, savedBalloonCharges, savedProposalPricing, type SavedPaymentSummary } from "@/lib/proposal-payment-label";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const percent = (rate: number) => `${(rate * 100).toLocaleString("pt-BR", { maximumFractionDigits: 5 })}%`;

export function ProposalPriceCards({ proposal, legacy = false }: { proposal: SavedPaymentSummary; legacy?: boolean }) {
  const pricing = savedProposalPricing(proposal);
  if (!pricing) return legacy ? <><article><small>Preço de tabela</small><strong>{money.format(Number(proposal.list_price || 0))}</strong></article><article><small>Desconto</small><strong>{money.format(Number(proposal.discount_amount || 0))}</strong></article></> : null;
  return <>
    <article><small>Preço-base</small><strong>{money.format(pricing.base_amount)}</strong></article>
    <article><small>{proposal.commercial_plan === "investidor" ? "Desconto nas obras" : "Desconto do plano"}</small><strong>{money.format(pricing.discount_amount)}</strong><span>{percent(proposal.commercial_plan === "investidor" ? pricing.construction_discount_rate : pricing.discount_rate)}{proposal.commercial_plan === "investidor" ? " sobre as obras" : " sobre o preço-base"}</span></article>
    <article><small>Valor líquido</small><strong>{money.format(pricing.net_amount)}</strong></article>
  </>;
}

export function ProposalPricingNotes({ proposal }: { proposal: SavedPaymentSummary }) {
  const pricing = savedProposalPricing(proposal), balloons = savedBalloonCharges(proposal), description = proposalDiscountDescription(proposal);
  if (!description && !balloons) return null;
  return <section className="public-notes" aria-label="Composição das condições comerciais">
    <h2>Condições comerciais</h2>
    {description && <p>{description}</p>}
    {pricing && proposal.commercial_plan === "investidor" && <p>Obras antes do desconto: <strong>{money.format(pricing.construction_base_amount)}</strong>. Desconto nas obras: <strong>{money.format(pricing.construction_discount_amount)}</strong>. Obras a pagar: <strong>{money.format(pricing.construction_net_amount)}</strong>.</p>}
    {balloons && <>
      <p>Capital dos balões: <strong>{money.format(balloons.principal)}</strong>. Juros dos balões: <strong>{money.format(balloons.interest)}</strong>. Total dos balões com juros: <strong>{money.format(balloons.total)}</strong>.</p>
      <p>Os balões seguem a taxa mensal de {percent(Number(proposal.monthly_interest_rate || 0))}, com juros compostos até cada vencimento. A correção monetária pelo índice contratado é separada desses juros; sua variação futura não está projetada no cronograma.</p>
    </>}
  </section>;
}

export function ProposalInstallmentAmount({ installment }: { installment: { amount: unknown; principal_amount?: unknown; interest_amount?: unknown } }) {
  const details = installment.principal_amount != null && installment.interest_amount != null;
  return <strong>{money.format(Number(installment.amount))}{details && <small style={{ display: "block", fontWeight: 400, fontSize: 11, lineHeight: 1.5 }}>Capital: {money.format(Number(installment.principal_amount))}<br />Juros: {money.format(Number(installment.interest_amount))}</small>}</strong>;
}
