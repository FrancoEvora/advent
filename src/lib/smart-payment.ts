import { calendarMonth, roundMoney, type PaymentRow } from "./broker-payment-plan.ts";
import { maximumBalloons, policyEntryRate, policyMonthlyRate, type CommercialPolicy } from "./commercial-policy.ts";
import { buildProposalPlan, getProposalPlanConfig, getProposalPlanPolicy, isProposalPlanDate, proposalFlexFirstDue, proposalPercentageAmount, proposalPlanMinimumBalanceDate, quoteProposalPlan, type ProposalPlanInput } from "./proposal-plans.ts";

export type SmartPaymentPolicy = CommercialPolicy & {
  allow_down_payment_installments?: boolean; down_payment_frequency_days?: number; grace_months?: number;
  min_installment?: number; indexer?: string | null; active?: boolean; valid_from?: string | null; valid_until?: string | null;
};
export type SmartPaymentRequest = {
  policy: SmartPaymentPolicy | undefined; baseAmount: number; targetMonthly: number; date: string;
  maxEntryTotal?: number; allowBalloons: boolean; maxBalloonPayment?: number;
};
export type SmartPaymentChoice = {
  commercialPlan: "flex" | "investidor"; months: number; downPercent: number; downCount: number;
  balloonPercent: number; balloonCount: number; constructionCount: number;
};
export type SmartPaymentAlternative = SmartPaymentChoice & {
  title: string; input: ProposalPlanInput; rows: PaymentRow[]; entryTotal: number; entryMaximum: number;
  monthly: number; constructionMaximum: number; recurringMaximum: number; balloonMaximum: number;
  peakMonth: number; total: number; lastDue: string; meetsTarget: boolean;
};
export type SmartPaymentResult = { alternatives: SmartPaymentAlternative[]; message: string };

const ceilPercent = (value: number) => Math.ceil((value - 1e-9) * 100) / 100;
const floorPercent = (value: number) => Math.floor((value + 1e-9) * 100) / 100;
const finite = (value: number, min = 0, max = 1e9) => Number.isFinite(value) && value >= min && value <= max;
const annuity = (principal: number, count: number, rate: number) => rate ? principal * rate / (1 - (1 + rate) ** -count) : principal / count;
const ceilShare = (amount: number, count: number) => Math.ceil(Math.round(amount * 100) / count) / 100;
const key = (choice: SmartPaymentChoice) => JSON.stringify([choice.commercialPlan, choice.months, choice.downPercent, choice.downPercent ? choice.downCount : 1, choice.balloonPercent, choice.balloonCount, choice.constructionCount]);

/** Build every selected option through the same quote and schedule used by the manual simulator. */
export function smartPaymentInput(request: SmartPaymentRequest, choice: SmartPaymentChoice): ProposalPlanInput | undefined {
  const { policy: base, baseAmount, date } = request;
  const policy = getProposalPlanPolicy(base, choice.commercialPlan);
  const config = getProposalPlanConfig(base, choice.commercialPlan);
  if (!policy || !config) return;
  const investor = choice.commercialPlan === "investidor";
  const versioned = base?.parameters?.proposal_calculation_version === 2;
  const quote = versioned ? quoteProposalPlan({ baseAmount, policy: base, commercialPlan: choice.commercialPlan,
    downPaymentPercent: choice.downPercent, downCount: choice.downCount, constructionCount: choice.constructionCount }) : undefined;
  if (versioned && !quote) return;
  const salePrice = quote?.net_amount ?? baseAmount;
  const downPayment = quote?.entry_net_amount ?? proposalPercentageAmount(investor ? baseAmount : salePrice, choice.downPercent);
  const constructionTotal = investor ? quote?.construction_net_amount ?? roundMoney(baseAmount * Number(config.construction_pct)) : 0;
  const balloonTotal = choice.balloonCount ? investor ? roundMoney(Number(config.construction_balloon_count) * Number(config.construction_balloon_amount))
    : proposalPercentageAmount(quote?.entry_discount_version ? baseAmount : salePrice, choice.balloonPercent) : 0;
  const parallel = !investor && config.financing_start_rule === "proposal_plus_30_days";
  const downDue = choice.downCount > 1 ? parallel ? proposalFlexFirstDue(date) : calendarMonth(date, 1) : date;
  const downFrequencyDays = policy.down_payment_frequency_days || 30;
  const sequential = investor && config.construction_start_rule === "after_entry";
  const constructionFirstDue = sequential ? proposalPlanMinimumBalanceDate(downDue, choice.downCount, downFrequencyDays)
    : choice.downCount > 1 ? downDue : calendarMonth(downDue, 1);
  const firstDue = parallel ? proposalFlexFirstDue(date) : proposalPlanMinimumBalanceDate(downDue, choice.downCount, downFrequencyDays,
    investor ? constructionFirstDue : undefined, investor ? choice.constructionCount : 0);
  return { commercialPlan: choice.commercialPlan, commercialQuote: quote, salePrice, downPayment, downCount: choice.downCount,
    downDue, downRate: policyEntryRate(policy, choice.downCount), downFrequencyDays, months: choice.months,
    monthlyRate: policyMonthlyRate(policy, choice.months), method: "price", firstDue, graceMonths: policy.grace_months || 0,
    balloonTotal, balloonCount: choice.balloonCount, balloonFrequency: policy.balloon_frequency_months || 12,
    constructionTotal, constructionCount: choice.constructionCount, constructionFirstDue,
    ...(parallel ? { financingStartRule: "proposal_plus_30_days", scheduleReferenceDate: date } : {}),
    ...(sequential ? { constructionStartRule: "after_entry" } : {}) };
}

type Candidate = SmartPaymentChoice & { input: ProposalPlanInput; entryTotal: number; monthly: number; recurringMaximum: number; balloonMaximum: number; duration: number; cost: number };
function candidate(request: SmartPaymentRequest, choice: SmartPaymentChoice): Candidate | undefined {
  const input = smartPaymentInput(request, choice);
  if (!input) return;
  const investor = choice.commercialPlan === "investidor";
  const principal = roundMoney(input.salePrice - input.downPayment - (investor ? input.constructionTotal! : input.balloonTotal));
  if (principal <= 0) return;
  const monthly = roundMoney(annuity(principal, input.months, input.monthlyRate));
  const entryTotal = input.downRate ? roundMoney(annuity(input.downPayment, input.downCount, input.downRate)) * input.downCount : input.downPayment;
  const constructionMaximum = investor ? ceilShare(input.constructionTotal! - input.balloonTotal, choice.constructionCount) : 0;
  const balloonMaximum = input.balloonCount ? roundMoney(ceilShare(input.balloonTotal, input.balloonCount) *
    (input.commercialQuote?.balloon_interest_mode === "compound_monthly" ? (1 + input.monthlyRate) ** (input.balloonCount * input.balloonFrequency) : 1)) : 0;
  if (![monthly, entryTotal, constructionMaximum, balloonMaximum].every(value => finite(value, 0, 1e12))
    || monthly < Number(request.policy?.min_installment || 0)
    || (request.maxEntryTotal !== undefined && roundMoney(entryTotal) > request.maxEntryTotal)
    || (request.maxBalloonPayment !== undefined && balloonMaximum > request.maxBalloonPayment)) return;
  // Calendar duration includes entry and construction stages, not just financing.
  const duration = input.months + (investor ? choice.constructionCount : 0) + choice.downCount;
  return { ...choice, input, entryTotal: roundMoney(entryTotal), monthly, recurringMaximum: Math.max(monthly, constructionMaximum), balloonMaximum,
    duration, cost: entryTotal + monthly * input.months + (investor ? input.constructionTotal! - input.balloonTotal : 0) + balloonMaximum * input.balloonCount };
}

function finalize(request: SmartPaymentRequest, item: Candidate, title: string): SmartPaymentAlternative | undefined {
  const rows = buildProposalPlan(item.input);
  if (!rows.length || rows.some(row => !finite(row.amount, 0, 1e12))) return;
  const totals: Record<string, { recurring: number; all: number }> = {};
  for (const row of rows) {
    const month = totals[row.due_date.slice(0, 7)] ??= { recurring: 0, all: 0 };
    month.all += row.amount;
    if (row.installment_type === "mensal" || row.installment_type === "reforco") month.recurring += row.amount;
  }
  const amounts = (type: PaymentRow["installment_type"]) => rows.filter(row => row.installment_type === type).map(row => row.amount);
  const entryTotal = roundMoney(amounts("entrada").reduce((sum, amount) => sum + amount, 0));
  const balloonMaximum = Math.max(0, ...amounts("balao"));
  const recurringMaximum = roundMoney(Math.max(...Object.values(totals).map(month => month.recurring)));
  if ((request.maxEntryTotal !== undefined && entryTotal > request.maxEntryTotal)
    || (request.maxBalloonPayment !== undefined && balloonMaximum > request.maxBalloonPayment)) return;
  return { ...item, title, rows, entryTotal, entryMaximum: Math.max(0, ...amounts("entrada")),
    monthly: Math.max(0, ...amounts("mensal")), constructionMaximum: Math.max(0, ...amounts("reforco")), recurringMaximum, balloonMaximum,
    peakMonth: roundMoney(Math.max(...Object.values(totals).map(month => month.all))),
    total: roundMoney(rows.reduce((sum, row) => sum + row.amount, 0)), lastDue: rows.map(row => row.due_date).sort().at(-1)!,
    meetsTarget: recurringMaximum <= request.targetMonthly };
}

export function suggestSmartPayments(request: SmartPaymentRequest): SmartPaymentResult {
  const { policy: base, baseAmount, targetMonthly, date } = request;
  const empty = (message: string): SmartPaymentResult => ({ alternatives: [], message });
  if (!finite(baseAmount, .01) || !finite(targetMonthly, .01) || !isProposalPlanDate(date)
    || (request.maxEntryTotal !== undefined && !finite(request.maxEntryTotal))
    || (request.maxBalloonPayment !== undefined && !finite(request.maxBalloonPayment))) return empty("Informe a parcela desejada e limites válidos para simular.");
  if (!base || base.active === false || (base.valid_from && base.valid_from > date) || (base.valid_until && base.valid_until < date)) return empty("Não há política comercial vigente para esta simulação.");
  const candidates = new Map<string, Candidate>();
  const add = (choice: SmartPaymentChoice) => { const item = candidate(request, choice); if (item) candidates.set(key(item), item); };
  const flex = getProposalPlanPolicy(base, "flex");
  if (flex && Number.isInteger(flex.max_installments) && flex.max_installments > 0 && flex.max_installments <= 360) {
    const minDown = ceilPercent(Number(flex.min_down_payment_pct) * 100);
    const maxDownCount = flex.allow_down_payment_installments === false ? 1 : Math.min(36, flex.max_down_payment_installments || 1);
    const explicitTerms = getProposalPlanConfig(base, "flex")?.allowed_terms ?? flex.parameters?.allowed_terms;
    const terms = Array.isArray(explicitTerms) && explicitTerms.length ? explicitTerms.filter(term => Number.isInteger(term) && term > 0 && term <= flex.max_installments)
      : Array.from({ length: flex.max_installments }, (_, i) => i + 1);
    for (let downCount = 1; downCount <= maxDownCount; downCount++) {
      const choice: SmartPaymentChoice = { commercialPlan: "flex", months: 1, downPercent: minDown, downCount, balloonPercent: 0, balloonCount: 0, constructionCount: 0 };
      // Find the largest entry percentage whose actual cash payments fit the supplied budget.
      let maxDown = 99.99;
      if (request.maxEntryTotal !== undefined) {
        let low = 0, high = 9999;
        while (low < high) {
          const mid = Math.ceil((low + high) / 2), input = smartPaymentInput(request, { ...choice, downPercent: mid / 100 });
          const total = input ? input.downRate ? roundMoney(annuity(input.downPayment, downCount, input.downRate)) * downCount : input.downPayment : Infinity;
          if (roundMoney(total) <= request.maxEntryTotal) low = mid; else high = mid - 1;
        }
        maxDown = low / 100;
      }
      if (!finite(minDown, 0, 100) || maxDown < minDown) continue;
      for (const months of terms) {
        const rate = policyMonthlyRate(flex, months);
        if (!finite(rate, 0, .1)) continue;
        const capacity = rate ? targetMonthly * (1 - (1 + rate) ** -months) / rate : targetMonthly * months;
        const maximumCount = request.allowBalloons ? maximumBalloons(flex, months) : 0;
        for (let count = 0; count <= maximumCount; count++) {
          const factor = base.parameters?.proposal_calculation_version === 2 ? (1 + rate) ** (count * flex.balloon_frequency_months) : 1;
          const maximumBalloon = count ? Math.min(baseAmount * Number(flex.balloon_limit_pct || 0),
            request.maxBalloonPayment === undefined ? Infinity : Math.max(0, request.maxBalloonPayment - .01) * count / factor) : 0;
          const maxBalloonPercent = floorPercent(maximumBalloon / baseAmount * 100);
          const downPercent = Math.min(maxDown, Math.max(minDown, ceilPercent((baseAmount - capacity) / baseAmount * 100 - maxBalloonPercent)));
          if (downPercent === 0 && downCount > 1) continue;
          const entryBase = proposalPercentageAmount(baseAmount, downPercent);
          const balloonPercent = Math.min(maxBalloonPercent, Math.max(0, ceilPercent((baseAmount - entryBase - capacity) / baseAmount * 100)));
          add({ ...choice, months, downPercent, balloonPercent, balloonCount: balloonPercent > 0 ? count : 0 });
        }
      }
    }
  }
  const investor = getProposalPlanPolicy(base, "investidor"), config = getProposalPlanConfig(base, "investidor");
  if (investor && config?.allowed_terms) {
    for (const months of config.allowed_terms) for (let downCount = 1; downCount <= investor.max_down_payment_installments; downCount++) {
      for (let constructionCount = 1; constructionCount <= Number(config.max_construction_installments); constructionCount++) {
        for (const balloons of request.allowBalloons ? [false, true] : [false]) {
          if (balloons && (constructionCount !== config.max_construction_installments || !config.construction_balloon_count)) continue;
          add({ commercialPlan: "investidor", months, downPercent: investor.min_down_payment_pct * 100, downCount,
            constructionCount, balloonPercent: 0, balloonCount: balloons ? Number(config.construction_balloon_count) : 0 });
        }
      }
    }
  }
  const all = [...candidates.values()];
  if (!all.length) return empty("Nenhuma composição atende aos limites informados. Reveja a entrada disponível, o limite de reforços ou o lote selecionado.");
  const feasible = all.filter(item => item.recurringMaximum <= targetMonthly);
  const selected: SmartPaymentAlternative[] = [];
  const used = new Set<string>();
  const pick = (pool: Candidate[], title: string, accept?: (item: SmartPaymentAlternative) => boolean) => {
    for (const item of pool) {
      if (used.has(key(item))) continue;
      const result = finalize(request, item, title);
      if (!result || (accept && !accept(result))) continue;
      selected.push(result); used.add(key(item)); return result;
    }
  };
  const entryOrder = (a: Candidate, b: Candidate) => a.entryTotal - b.entryTotal || a.balloonMaximum - b.balloonMaximum || a.duration - b.duration || a.cost - b.cost;
  const fits = (item: SmartPaymentAlternative) => item.meetsTarget;
  const light = pick([...feasible].sort(entryOrder), "Preservar a entrada", fits);
  const plain = pick(feasible.filter(item => !item.balloonCount).sort(entryOrder), "Sem balões", fits);
  // A shorter-term option must remain within the user's entry cap. When no cap
  // was supplied, offer an explicit trade-off of at most 10% of base price above
  // the least-entry solution; never describe that amount as available money.
  const entryEnvelope = request.maxEntryTotal ?? Math.min(baseAmount, (light?.entryTotal || 0) + baseAmount * .1);
  const duration = (item: SmartPaymentAlternative) => Number(item.lastDue.slice(0, 4)) * 12 + Number(item.lastDue.slice(5, 7));
  const reference = plain || light;
  pick(feasible.filter(item => item.entryTotal <= entryEnvelope).sort((a, b) => a.duration - b.duration || entryOrder(a, b)), "Prazo reduzido",
    item => fits(item) && (!reference || duration(item) < duration(reference)));
  // Distinct feasible compositions fill any remaining slots; no duplicate cards.
  while (selected.length < 3) {
    const next = pick([...feasible].sort((a, b) => a.balloonMaximum - b.balloonMaximum || entryOrder(a, b)), "Outra composição", fits);
    if (!next) break;
  }
  if (!selected.length) pick(all.sort((a, b) => a.recurringMaximum - b.recurringMaximum || entryOrder(a, b)), "Mais próxima da meta");
  return { alternatives: selected, message: selected.some(item => item.meetsTarget)
    ? `${selected.length} alternativa${selected.length === 1 ? "" : "s"} dentro da parcela desejada. Compare também a entrada e os reforços.`
    : "A parcela desejada não foi alcançada com estes limites. Esta é a composição mais próxima encontrada nas regras vigentes." };
}
