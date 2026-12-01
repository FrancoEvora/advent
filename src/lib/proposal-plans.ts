import { buildBrokerPlan, calendarMonth, entryDate, roundMoney, type BrokerPlanInput, type PaymentRow } from "./broker-payment-plan.ts";
import type { CommercialPolicy, InterestTier } from "./commercial-policy.ts";

export type ProposalPlanCode = "flex" | "safra" | "investidor" | "a_vista";
export const proposalPlans: ReadonlyArray<{ id: ProposalPlanCode; title: string; description: string }> = [
  { id: "flex", title: "Plano Flex", description: "Plano convencional, com entrada, parcelas mensais e balões opcionais." },
  { id: "safra", title: "Plano Safra", description: "Entrada à vista e saldo em até quatro balões anuais, sem juros e sem mensalidades." },
  { id: "investidor", title: "Plano Investidor/Construtor", description: "Pagamento em três etapas: entrada, obras e financiamento do saldo." },
  { id: "a_vista", title: "Pagamento à vista", description: "Pagamento único, sem juros, com desconto conforme a política comercial." },
];

export type ProposalPlanConfig = {
  enabled: boolean;
  down_payment_pct?: number;
  max_down_payment_installments?: number;
  construction_pct?: number;
  max_construction_installments?: number;
  allowed_terms?: number[];
  interest_rate_tiers?: InterestTier[];
  construction_balloon_count?: number;
  construction_balloon_amount?: number;
  construction_balloon_frequency_months?: number;
  discount_pct?: number;
  max_discount_pct?: number;
  max_balloon_count?: number;
  construction_discount_max_pct?: number;
  entry_discount_max_pct?: number;
  entry_discount_max_installments?: number;
  balloon_interest_mode?: "none" | "compound_monthly";
  financing_start_rule?: "proposal_plus_30_days";
  construction_start_rule?: "after_entry";
};

export type ProposalCommercialQuote = {
  calculation_version: 1 | 2;
  commercial_plan: ProposalPlanCode;
  base_amount: number;
  discount_rate: number;
  discount_amount: number;
  net_amount: number;
  construction_base_amount: number;
  construction_discount_rate: number;
  construction_discount_amount: number;
  construction_net_amount: number;
  balloon_interest_mode: "none" | "compound_monthly";
  entry_discount_version?: 1;
  entry_base_pct?: number;
  entry_base_amount?: number;
  entry_installments?: number;
  entry_discount_rate?: number;
  entry_discount_amount?: number;
  entry_net_amount?: number;
};

export type ProposalCommercialQuoteInput = {
  baseAmount: number;
  commercialPlan: ProposalPlanCode;
  policy: CommercialPolicy | undefined;
  balloonCount?: number;
  constructionCount?: number;
  downPaymentPercent?: number;
  downCount?: number;
};

export function proposalPlanLabel(code?: string | null): string {
  return proposalPlans.find(plan => plan.id === code)?.title ?? proposalPlans[0].title;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isIntegerIn = (value: unknown, minimum: number, maximum: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum;
const isNumberIn = (value: unknown, minimum: number, maximum: number): value is number => typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;

export function getProposalPlanConfig(policy: CommercialPolicy | undefined, code: ProposalPlanCode): ProposalPlanConfig | undefined {
  if (!policy) return undefined;
  const configurations = policy.parameters?.proposal_plans;
  const configured = isRecord(configurations) ? configurations[code] : undefined;
  // Existing policies and saved proposals continue to use the original Flex engine.
  if (configured === undefined) return code === "flex" ? { enabled: true } : undefined;
  if (!isRecord(configured)) return undefined;
  return { ...configured, enabled: configured.enabled === true } as ProposalPlanConfig;
}

type InvestorConfig = ProposalPlanConfig & Required<Pick<ProposalPlanConfig,
  "down_payment_pct" | "max_down_payment_installments" | "construction_pct" | "max_construction_installments"
  | "allowed_terms" | "interest_rate_tiers" | "construction_balloon_count" | "construction_balloon_amount"
  | "construction_balloon_frequency_months">>;
function isInvestorConfig(config: ProposalPlanConfig): config is InvestorConfig {
  if (!config.enabled || !isNumberIn(config.down_payment_pct, 0.000001, 1)
    || !isNumberIn(config.construction_pct, 0.000001, 1)
    || config.down_payment_pct + config.construction_pct >= 1
    || !isIntegerIn(config.max_down_payment_installments, 1, 36)
    || !isIntegerIn(config.max_construction_installments, 1, 360)
    || !isIntegerIn(config.construction_balloon_count, 0, 30)
    || !isNumberIn(config.construction_balloon_amount, 0, 1e9)
    || !isIntegerIn(config.construction_balloon_frequency_months, 1, 360)) return false;
  const terms = config.allowed_terms;
  const tiers = config.interest_rate_tiers;
  if (!Array.isArray(terms) || terms.length === 0 || !terms.every(term => isIntegerIn(term, 1, 360))
    || new Set(terms).size !== terms.length || !Array.isArray(tiers) || tiers.length === 0
    || !tiers.every(tier => isRecord(tier) && isIntegerIn(tier.max_installments, 1, 360) && isNumberIn(tier.monthly_interest_rate, 0, 0.1))) return false;
  if (!terms.every(term => tiers.some(tier => tier.max_installments === term))) return false;
  return config.construction_balloon_count === 0
    || (config.construction_balloon_amount > 0 && config.construction_balloon_count * config.construction_balloon_frequency_months <= config.max_construction_installments);
}

function decimalFraction(value: number): [bigint, bigint] {
  const [coefficient, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, fractional = ""] = coefficient.split(".");
  const exponent = Number(exponentText ?? 0) - fractional.length;
  const one = BigInt(1), ten = BigInt(10);
  return [BigInt(`${whole}${fractional}`) * (exponent > 0 ? ten ** BigInt(exponent) : one),
    exponent < 0 ? ten ** BigInt(-exponent) : one];
}

// Round a decimal percentage and a linear term fraction only once, at the cent.
// BigInt avoids binary floating point moving exact half-cent boundaries, and no
// rounded display rate is ever reused to calculate the monetary discount.
function percentageAmount(amount: number, rate: number, numerator = 1, denominator = 1): number {
  const [rateNumerator, rateDenominator] = decimalFraction(rate);
  const two = BigInt(2);
  const cents = BigInt(Math.round(roundMoney(amount) * 100));
  const scaled = cents * rateNumerator * BigInt(numerator);
  const divisor = rateDenominator * BigInt(denominator);
  return Number((scaled * two + divisor) / (divisor * two)) / 100;
}

/** Percentage points, not a fraction: 10 means 10%. Money inputs are rounded to cents first. */
export function proposalPercentageAmount(amount: number, percent: number): number {
  if (!isNumberIn(amount, 0, 1e9) || !isNumberIn(percent, 0, 100)) return NaN;
  return percentageAmount(amount, percent, 1, 100);
}

function cumulativeShare(amount: number, index: number, count: number): number {
  const cents = BigInt(Math.round(roundMoney(amount) * 100));
  const divisor = BigInt(count), two = BigInt(2);
  const cumulative = (position: number) => (cents * BigInt(position) * two + divisor) / (divisor * two);
  return Number(cumulative(index + 1) - cumulative(index)) / 100;
}

function compoundedAmount(amount: number, rate: number, months: number): number {
  const [rateNumerator, rateDenominator] = decimalFraction(rate);
  const cents = BigInt(Math.round(roundMoney(amount) * 100));
  const term = BigInt(months), two = BigInt(2);
  const scaled = cents * (rateDenominator + rateNumerator) ** term;
  const divisor = rateDenominator ** term;
  return Number((scaled * two + divisor) / (divisor * two)) / 100;
}

export function quoteProposalPlan(input: ProposalCommercialQuoteInput): ProposalCommercialQuote | undefined {
  if (!isNumberIn(input.baseAmount, 0.01, 1e9)) return undefined;
  const config = getProposalPlanConfig(input.policy, input.commercialPlan);
  if (!config?.enabled) return undefined;
  const configuredVersion = input.policy?.parameters?.proposal_calculation_version;
  if (configuredVersion !== undefined && configuredVersion !== 1 && configuredVersion !== 2) return undefined;
  const version = configuredVersion === 2 ? 2 : 1;
  const base = roundMoney(input.baseAmount);
  let discountRate = 0, discountAmount = 0, constructionBase = 0, constructionRate = 0, constructionDiscount = 0;
  let balloonInterestMode: ProposalCommercialQuote["balloon_interest_mode"] = "none";

  if (input.commercialPlan === "a_vista") {
    if (version !== 2 || !isNumberIn(config.discount_pct, 0, 1)) return undefined;
    discountRate = config.discount_pct;
    discountAmount = percentageAmount(base, discountRate);
  } else if (input.commercialPlan === "safra") {
    if (version === 2) {
      if (!isIntegerIn(config.max_balloon_count, 2, 4) || !isNumberIn(config.max_discount_pct, 0, 1)
        || !isIntegerIn(input.balloonCount, 1, config.max_balloon_count)) return undefined;
      const numerator = config.max_balloon_count - input.balloonCount;
      const denominator = config.max_balloon_count - 1;
      discountRate = config.max_discount_pct * numerator / denominator;
      discountAmount = percentageAmount(base, config.max_discount_pct, numerator, denominator);
    }
  } else if (input.commercialPlan === "investidor") {
    if (!isInvestorConfig(config) || !isIntegerIn(input.constructionCount, 1, config.max_construction_installments)) return undefined;
    constructionBase = percentageAmount(base, config.construction_pct);
    if (version === 2) {
      if (config.max_construction_installments < 2 || !isNumberIn(config.construction_discount_max_pct, 0, 1)) return undefined;
      const numerator = config.max_construction_installments - input.constructionCount;
      const denominator = config.max_construction_installments - 1;
      constructionRate = config.construction_discount_max_pct * numerator / denominator;
      constructionDiscount = percentageAmount(constructionBase, config.construction_discount_max_pct, numerator, denominator);
      discountRate = constructionRate * config.construction_pct;
      discountAmount = constructionDiscount;
    }
  } else if (input.commercialPlan === "flex") {
    if (version === 2) {
      if (config.balloon_interest_mode !== "compound_monthly") return undefined;
      balloonInterestMode = config.balloon_interest_mode;
    }
  } else return undefined;

  let entry: Partial<ProposalCommercialQuote> = {};
  if (version === 2 && (input.commercialPlan === "flex" || input.commercialPlan === "investidor")
    && config.entry_discount_max_pct !== undefined) {
    const maxCount = config.entry_discount_max_installments;
    const count = input.downCount;
    const percent = input.downPaymentPercent;
    if (!isNumberIn(config.entry_discount_max_pct, 0, 1)
      || !isIntegerIn(maxCount, 2, 36) || !isIntegerIn(count, 1, maxCount)
      || !isNumberIn(percent, 0, 100)) return undefined;
    const fraction = Number((percent / 100).toFixed(12));
    if (input.commercialPlan === "investidor" && Math.abs(fraction - Number(config.down_payment_pct)) > 1e-10) return undefined;
    if (fraction < Number(input.policy?.min_down_payment_pct ?? 0)) return undefined;
    const entryBase = percentageAmount(base, fraction);
    const entryDiscount = percentageAmount(entryBase, config.entry_discount_max_pct, maxCount - count, maxCount - 1);
    entry = { entry_discount_version: 1, entry_base_pct: fraction, entry_base_amount: entryBase,
      entry_installments: count, entry_discount_rate: config.entry_discount_max_pct * (maxCount - count) / (maxCount - 1),
      entry_discount_amount: entryDiscount, entry_net_amount: roundMoney(entryBase - entryDiscount) };
    discountAmount = roundMoney(discountAmount + entryDiscount);
    discountRate = discountAmount / base;
  }
  const net = roundMoney(base - discountAmount);
  if (net <= 0) return undefined;
  return {
    calculation_version: version, commercial_plan: input.commercialPlan,
    base_amount: base, discount_rate: discountRate, discount_amount: discountAmount, net_amount: net,
    construction_base_amount: constructionBase, construction_discount_rate: constructionRate,
    construction_discount_amount: constructionDiscount, construction_net_amount: roundMoney(constructionBase - constructionDiscount),
    balloon_interest_mode: balloonInterestMode,
    ...entry,
  };
}

export function getProposalPlanPolicy<T extends CommercialPolicy>(policy: T | undefined, code: ProposalPlanCode): T | undefined {
  if (!policy) return undefined;
  const config = getProposalPlanConfig(policy, code);
  if (!config?.enabled) return undefined;
  const version = policy.parameters?.proposal_calculation_version;
  if (version !== undefined && version !== 1 && version !== 2) return undefined;
  if (code === "flex") return version === 2 && config.balloon_interest_mode !== "compound_monthly" ? undefined : policy;
  if (code === "a_vista") {
    if (policy.parameters?.proposal_calculation_version !== 2 || !isNumberIn(config.discount_pct, 0, 1)) return undefined;
    return {
      ...policy,
      min_down_payment_pct: 1,
      monthly_interest_rate: 0,
      down_payment_interest_rate: 0,
      max_down_payment_installments: 1,
      allow_down_payment_installments: false,
      max_installments: 0,
      grace_months: 0,
      indexer: null,
      balloon_limit_pct: 0,
      parameters: {
        ...policy.parameters,
        interest_rate_tiers: [],
        allowed_terms: [],
        down_payment_options: [{ installments: 1, monthly_interest_rate: 0 }],
        annual_balloon_max_count: 0,
      },
    };
  }
  if (code === "safra" && version === 2 && (!isIntegerIn(config.max_balloon_count, 2, 4)
    || !isNumberIn(config.max_discount_pct, 0, 1))) return undefined;
  if (code === "safra") return {
    ...policy,
    monthly_interest_rate: 0,
    down_payment_interest_rate: 0,
    max_down_payment_installments: 1,
    allow_down_payment_installments: false,
    max_installments: 0,
    grace_months: 0,
    balloon_frequency_months: 12,
    balloon_limit_pct: 1,
    parameters: {
      ...policy.parameters,
      interest_rate_tiers: [],
      allowed_terms: [],
      down_payment_options: [{ installments: 1, monthly_interest_rate: 0 }],
      annual_balloon_max_count: isIntegerIn(config.max_balloon_count, 2, 4) ? config.max_balloon_count : 4,
    },
  };
  if (code !== "investidor" || !isInvestorConfig(config)
    || (version === 2 && (config.max_construction_installments < 2 || !isNumberIn(config.construction_discount_max_pct, 0, 1)))) return undefined;
  const terms = [...config.allowed_terms].sort((a, b) => a - b);
  const tiers = config.interest_rate_tiers.map(tier => ({ ...tier })).sort((a, b) => a.max_installments - b.max_installments);
  return {
    ...policy,
    min_down_payment_pct: config.down_payment_pct,
    max_down_payment_installments: config.max_down_payment_installments,
    allow_down_payment_installments: true,
    down_payment_frequency_days: 30,
    down_payment_interest_rate: 0,
    max_installments: terms[terms.length - 1],
    monthly_interest_rate: tiers.find(tier => tier.max_installments >= terms[terms.length - 1])!.monthly_interest_rate,
    grace_months: 0,
    balloon_frequency_months: config.construction_balloon_frequency_months,
    balloon_limit_pct: config.construction_pct,
    parameters: {
      ...policy.parameters,
      interest_rate_tiers: tiers,
      allowed_terms: terms,
      down_payment_options: [{ installments: config.max_down_payment_installments, monthly_interest_rate: 0 }],
      annual_balloon_max_count: config.construction_balloon_count,
    },
  };
}

export type ProposalPlanInput = BrokerPlanInput & {
  commercialPlan: ProposalPlanCode;
  /** salePrice and constructionTotal are already net; never apply this quote twice. */
  commercialQuote?: ProposalCommercialQuote;
  constructionTotal?: number;
  constructionCount?: number;
  constructionFirstDue?: string;
  firstBalloonDue?: string;
  financingStartRule?: "proposal_plus_30_days";
  scheduleReferenceDate?: string;
  constructionStartRule?: "after_entry";
};

export function isProposalPlanDate(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Thirty elapsed days, independent of entry count and calendar month length. */
export function proposalFlexFirstDue(referenceDate: string | undefined): string {
  if (!isProposalPlanDate(referenceDate)) return "";
  const date = new Date(`${referenceDate}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 30);
  return date.toISOString().slice(0, 10);
}

export function proposalPlanMinimumBalanceDate(downDue: string, downCount: number, downFrequencyDays: number, constructionFirstDue?: string, constructionCount = 0): string {
  if (!isProposalPlanDate(downDue) || !isIntegerIn(downCount, 1, 36) || !isIntegerIn(downFrequencyDays, 1, 365) || !isIntegerIn(constructionCount, 0, 360)) return "";
  let last = entryDate(downDue, downCount - 1, downFrequencyDays);
  if (constructionCount > 0) {
    if (!isProposalPlanDate(constructionFirstDue)) return "";
    const lastConstruction = calendarMonth(constructionFirstDue, constructionCount - 1);
    if (lastConstruction > last) last = lastConstruction;
  }
  return calendarMonth(last, 1);
}

export function proposalPlanDefaultSafraDate(downDue: string, downCount: number, downFrequencyDays: number): string {
  if (!isProposalPlanDate(downDue) || !isIntegerIn(downCount, 1, 36) || !isIntegerIn(downFrequencyDays, 1, 365)) return "";
  return calendarMonth(entryDate(downDue, downCount - 1, downFrequencyDays), 12);
}

function validInput(input: BrokerPlanInput): boolean {
  return isNumberIn(input.salePrice, 0.01, 1e9) && isNumberIn(input.downPayment, 0, input.salePrice)
    && isNumberIn(input.balloonTotal, 0, input.salePrice) && isNumberIn(input.downRate, 0, 0.1)
    && isNumberIn(input.monthlyRate, 0, 0.1) && isIntegerIn(input.downCount, 1, 36)
    && isIntegerIn(input.months, 1, 360) && isIntegerIn(input.balloonCount, 0, 30)
    && isIntegerIn(input.balloonFrequency, 1, 360) && isIntegerIn(input.graceMonths, 0, 360)
    && isIntegerIn(input.downFrequencyDays, 1, 365)
    && (input.method === "price" || input.method === "sacoc")
    && isProposalPlanDate(input.downDue) && isProposalPlanDate(input.firstDue)
    && ((input.balloonCount === 0 && input.balloonTotal === 0) || (input.balloonCount > 0 && input.balloonTotal > 0));
}

const validRows = (rows: PaymentRow[]) => rows.every(row => isProposalPlanDate(row.due_date) && isNumberIn(row.amount, 0, 1e12));

function quoteMatchesInput(input: ProposalPlanInput): boolean {
  const quote = input.commercialQuote;
  if (!quote) return true;
  const money = [quote.base_amount, quote.discount_amount, quote.net_amount, quote.construction_base_amount,
    quote.construction_discount_amount, quote.construction_net_amount];
  if ((quote.calculation_version !== 1 && quote.calculation_version !== 2) || quote.commercial_plan !== input.commercialPlan
    || !money.every(value => isNumberIn(value, 0, 1e9) && roundMoney(value) === value)
    || quote.base_amount <= 0 || quote.net_amount <= 0
    || !isNumberIn(quote.discount_rate, 0, 1) || !isNumberIn(quote.construction_discount_rate, 0, 1)
    || roundMoney(quote.base_amount - quote.discount_amount) !== quote.net_amount
    || roundMoney(quote.construction_base_amount - quote.construction_discount_amount) !== quote.construction_net_amount
    || quote.construction_base_amount > quote.base_amount
    || roundMoney(input.salePrice) !== quote.net_amount) return false;
  if (quote.calculation_version === 1 && (quote.discount_amount !== 0 || quote.construction_discount_amount !== 0
    || quote.balloon_interest_mode !== "none")) return false;
  const hasEntry = quote.entry_discount_version !== undefined;
  const entryDiscount = hasEntry ? quote.entry_discount_amount! : 0;
  if (hasEntry && (quote.entry_discount_version !== 1 || quote.calculation_version !== 2
    || !["flex", "investidor"].includes(input.commercialPlan)
    || ![quote.entry_base_amount, quote.entry_discount_amount, quote.entry_net_amount].every(value => isNumberIn(value, 0, 1e9) && roundMoney(value) === value)
    || !isNumberIn(quote.entry_base_pct, 0, 1) || !isNumberIn(quote.entry_discount_rate, 0, 1)
    || quote.entry_installments !== input.downCount || input.downRate !== 0
    || quote.entry_base_amount !== percentageAmount(quote.base_amount, quote.entry_base_pct!)
    || roundMoney(quote.entry_base_amount! - entryDiscount) !== quote.entry_net_amount
    || quote.entry_net_amount !== roundMoney(input.downPayment))) return false;
  if (input.commercialPlan === "investidor") {
    if (roundMoney(input.constructionTotal ?? NaN) !== quote.construction_net_amount
      || quote.discount_amount !== roundMoney(quote.construction_discount_amount + entryDiscount)) return false;
  } else if (quote.construction_base_amount !== 0 || quote.construction_discount_amount !== 0
    || quote.construction_net_amount !== 0 || quote.construction_discount_rate !== 0) return false;
  if (input.commercialPlan === "flex") return quote.discount_amount === entryDiscount && (hasEntry || quote.discount_rate === 0)
    && quote.balloon_interest_mode === (quote.calculation_version === 2 ? "compound_monthly" : "none");
  return quote.balloon_interest_mode === "none";
}

function buildCashPlan(input: ProposalPlanInput): PaymentRow[] {
  if (input.commercialQuote?.calculation_version !== 2 || input.method !== "price"
    || input.months !== 0 || input.downCount !== 1 || input.downRate !== 0 || input.monthlyRate !== 0
    || input.graceMonths !== 0 || input.balloonCount !== 0 || input.balloonTotal !== 0
    || !isProposalPlanDate(input.downDue) || !isNumberIn(input.downPayment, 0.01, 1e9)
    || roundMoney(input.downPayment) !== input.commercialQuote.net_amount) return [];
  return [{ installment_number: 1, installment_type: "entrada", phase: "entrada", due_date: input.downDue,
    amount: input.commercialQuote.net_amount }];
}

function buildVersionedFlexPlan(input: ProposalPlanInput): PaymentRow[] {
  if (input.financingStartRule === "proposal_plus_30_days"
    && (!isProposalPlanDate(input.scheduleReferenceDate) || input.firstDue !== proposalFlexFirstDue(input.scheduleReferenceDate) || input.graceMonths !== 0)) return [];
  // A missing quote or version 1 is intentionally byte-for-byte compatible.
  if (input.commercialQuote?.calculation_version !== 2) return buildBrokerPlan(input);
  if (!validInput(input) || input.downPayment + input.balloonTotal > input.salePrice
    || input.balloonCount * input.balloonFrequency > input.months) return [];
  let balloonIndex = 0, entryIndex = 0;
  const rows = buildBrokerPlan(input).map(row => {
    if (row.installment_type === "entrada" && input.downRate === 0) {
      return { ...row, amount: cumulativeShare(input.downPayment, entryIndex++, input.downCount) };
    }
    if (row.installment_type !== "balao") return row;
    // Grace postpones dates only, matching the existing monthly financing rule.
    const principal = cumulativeShare(input.balloonTotal, balloonIndex, input.balloonCount);
    const months = ++balloonIndex * input.balloonFrequency;
    const amount = compoundedAmount(principal, input.monthlyRate, months);
    return { ...row, amount, principal_amount: principal, interest_amount: roundMoney(amount - principal) };
  });
  return validRows(rows) ? rows : [];
}

function buildSafraPlan(input: ProposalPlanInput): PaymentRow[] {
  if (!isNumberIn(input.salePrice, 0.01, 1e9) || !isNumberIn(input.downPayment, 0, input.salePrice)
    || !isNumberIn(input.balloonTotal, 0, input.salePrice) || !isIntegerIn(input.downCount, 1, 36)
    || !isIntegerIn(input.downFrequencyDays, 1, 365) || !isIntegerIn(input.balloonCount, 0, 4)
    || !isProposalPlanDate(input.downDue) || input.months !== 0 || input.method !== "price"
    || input.downRate !== 0 || input.monthlyRate !== 0 || input.graceMonths !== 0
    || input.balloonFrequency !== 12) return [];

  const price = roundMoney(input.salePrice);
  const down = roundMoney(input.downPayment);
  const balance = roundMoney(price - down);
  const downCount = down > 0 ? input.downCount : 1;
  if (down > 0 && downCount !== 1) return [];
  if (input.commercialQuote?.calculation_version === 2 && balance <= 0) return [];
  if (roundMoney(input.balloonTotal) !== balance || (balance > 0 ? input.balloonCount < 1 : input.balloonCount !== 0)) return [];
  if (balance > 0 && (!isProposalPlanDate(input.firstBalloonDue)
    || input.firstBalloonDue < proposalPlanMinimumBalanceDate(input.downDue, downCount, input.downFrequencyDays))) return [];

  // Safra has no monthly financing stage. firstDue belongs to the legacy input
  // shape; only the first annual balloon determines the remaining payment dates.
  const entryRows = buildBrokerPlan({ ...input, salePrice: down, downPayment: down, downCount,
    firstDue: input.downDue, months: 0, balloonTotal: 0, balloonCount: 0 })
    .map(row => ({ ...row, phase: "entrada" as const }));
  const balloonRows: PaymentRow[] = Array.from({ length: input.balloonCount }, (_, i) => ({
    installment_number: 0, installment_type: "balao", phase: "safra",
    due_date: calendarMonth(input.firstBalloonDue!, i * 12),
    amount: input.commercialQuote?.calculation_version === 2 ? cumulativeShare(balance, i, input.balloonCount)
      : roundMoney(roundMoney(balance * (i + 1) / input.balloonCount) - roundMoney(balance * i / input.balloonCount)),
  }));
  const rows = [...entryRows, ...balloonRows].map((row, index) => ({ ...row, installment_number: index + 1 }));
  return validRows(rows) && roundMoney(rows.reduce((total, row) => total + row.amount, 0)) === price ? rows : [];
}

export function buildProposalPlan(input: ProposalPlanInput): PaymentRow[] {
  if (!quoteMatchesInput(input)) return [];
  if (input.commercialPlan === "flex") return buildVersionedFlexPlan(input);
  if (input.commercialPlan === "a_vista") return buildCashPlan(input);
  if (input.commercialPlan === "safra") return buildSafraPlan(input);
  if (!validInput(input) || input.method !== "price") return [];

  if (input.commercialPlan !== "investidor") return [];
  const { constructionTotal, constructionCount, constructionFirstDue } = input;
  if (!isNumberIn(constructionTotal, 0.01, input.salePrice) || !isIntegerIn(constructionCount, 1, 360)
    || !isProposalPlanDate(constructionFirstDue) || constructionFirstDue < input.downDue
    || (input.constructionStartRule === "after_entry" && constructionFirstDue < proposalPlanMinimumBalanceDate(input.downDue, input.downCount, input.downFrequencyDays))
    || input.downRate !== 0 || input.graceMonths !== 0
    || roundMoney(input.balloonTotal) > roundMoney(constructionTotal)
    || roundMoney(input.downPayment + constructionTotal) > roundMoney(input.salePrice)
    || (input.balloonCount > 0 && input.balloonCount * input.balloonFrequency > constructionCount)
    || input.firstDue < proposalPlanMinimumBalanceDate(input.downDue, input.downCount, input.downFrequencyDays, constructionFirstDue, constructionCount)) return [];

  const version2 = input.commercialQuote?.calculation_version === 2;
  const entryRows = buildBrokerPlan({ ...input, salePrice: input.downPayment, months: 0, balloonTotal: 0, balloonCount: 0 })
    .map((row, i) => ({ ...row, phase: "entrada" as const,
      amount: version2 ? cumulativeShare(input.downPayment, i, input.downCount) : row.amount }));
  const workPrincipal = roundMoney(constructionTotal - input.balloonTotal);
  const workRows: PaymentRow[] = Array.from({ length: constructionCount }, (_, i) => ({
    installment_number: 0, installment_type: "reforco", phase: "obras",
    due_date: calendarMonth(constructionFirstDue, i),
    amount: version2 ? cumulativeShare(workPrincipal, i, constructionCount)
      : roundMoney(roundMoney(workPrincipal * (i + 1) / constructionCount) - roundMoney(workPrincipal * i / constructionCount)),
  }));
  const balanceRows = buildBrokerPlan({ ...input, salePrice: roundMoney(input.salePrice - input.downPayment - constructionTotal), downPayment: 0, downCount: 1, balloonTotal: 0, balloonCount: 0 })
    .map(row => ({ ...row, phase: "saldo" as const }));
  const balloons: PaymentRow[] = Array.from({ length: input.balloonCount }, (_, i) => ({
    installment_number: 0, installment_type: "balao", phase: "obras",
    due_date: calendarMonth(constructionFirstDue, (i + 1) * input.balloonFrequency - 1),
    amount: version2 ? cumulativeShare(input.balloonTotal, i, input.balloonCount)
      : roundMoney(roundMoney(input.balloonTotal * (i + 1) / input.balloonCount) - roundMoney(input.balloonTotal * i / input.balloonCount)),
  }));
  const rows = [...entryRows, ...workRows, ...balanceRows, ...balloons].map((row, index) => ({ ...row, installment_number: index + 1 }));
  return validRows(rows) ? rows : [];
}
