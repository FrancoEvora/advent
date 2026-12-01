import { buildBrokerPlan, calendarMonth, entryDate, roundMoney, type BrokerPlanInput, type PaymentRow } from "./broker-payment-plan.ts";
import type { CommercialPolicy, InterestTier } from "./commercial-policy.ts";

export type ProposalPlanCode = "flex" | "safra" | "investidor";
export const proposalPlans: ReadonlyArray<{ id: ProposalPlanCode; title: string; description: string }> = [
  { id: "flex", title: "Plano Flex", description: "Plano convencional, com entrada, parcelas mensais e balões opcionais." },
  { id: "safra", title: "Plano Safra", description: "Entrada à vista e saldo em até quatro balões anuais, sem juros e sem mensalidades." },
  { id: "investidor", title: "Plano Investidor/Construtor", description: "Pagamento em três etapas: entrada, obras e financiamento do saldo." },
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

type InvestorConfig = Required<ProposalPlanConfig>;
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

export function getProposalPlanPolicy<T extends CommercialPolicy>(policy: T | undefined, code: ProposalPlanCode): T | undefined {
  if (!policy) return undefined;
  const config = getProposalPlanConfig(policy, code);
  if (!config?.enabled) return undefined;
  if (code === "flex") return policy;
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
      annual_balloon_max_count: 4,
    },
  };
  if (code !== "investidor" || !isInvestorConfig(config)) return undefined;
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
  constructionTotal?: number;
  constructionCount?: number;
  constructionFirstDue?: string;
  firstBalloonDue?: string;
};

export function isProposalPlanDate(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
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
    amount: roundMoney(roundMoney(balance * (i + 1) / input.balloonCount) - roundMoney(balance * i / input.balloonCount)),
  }));
  const rows = [...entryRows, ...balloonRows].map((row, index) => ({ ...row, installment_number: index + 1 }));
  return validRows(rows) && roundMoney(rows.reduce((total, row) => total + row.amount, 0)) === price ? rows : [];
}

export function buildProposalPlan(input: ProposalPlanInput): PaymentRow[] {
  // Deliberately keep legacy schedules, ordering and rounding byte-for-byte compatible.
  if (input.commercialPlan === "flex") return buildBrokerPlan(input);
  if (input.commercialPlan === "safra") return buildSafraPlan(input);
  if (!validInput(input) || input.method !== "price") return [];

  if (input.commercialPlan !== "investidor") return [];
  const { constructionTotal, constructionCount, constructionFirstDue } = input;
  if (!isNumberIn(constructionTotal, 0.01, input.salePrice) || !isIntegerIn(constructionCount, 1, 360)
    || !isProposalPlanDate(constructionFirstDue) || constructionFirstDue < input.downDue
    || input.downRate !== 0 || input.graceMonths !== 0
    || roundMoney(input.balloonTotal) > roundMoney(constructionTotal)
    || roundMoney(input.downPayment + constructionTotal) > roundMoney(input.salePrice)
    || (input.balloonCount > 0 && input.balloonCount * input.balloonFrequency > constructionCount)
    || input.firstDue < proposalPlanMinimumBalanceDate(input.downDue, input.downCount, input.downFrequencyDays, constructionFirstDue, constructionCount)) return [];

  const entryRows = buildBrokerPlan({ ...input, salePrice: input.downPayment, months: 0, balloonTotal: 0, balloonCount: 0 })
    .map(row => ({ ...row, phase: "entrada" as const }));
  const workPrincipal = roundMoney(constructionTotal - input.balloonTotal);
  const workRows: PaymentRow[] = Array.from({ length: constructionCount }, (_, i) => ({
    installment_number: 0, installment_type: "reforco", phase: "obras",
    due_date: calendarMonth(constructionFirstDue, i),
    amount: roundMoney(roundMoney(workPrincipal * (i + 1) / constructionCount) - roundMoney(workPrincipal * i / constructionCount)),
  }));
  const balanceRows = buildBrokerPlan({ ...input, salePrice: roundMoney(input.salePrice - input.downPayment - constructionTotal), downPayment: 0, downCount: 1, balloonTotal: 0, balloonCount: 0 })
    .map(row => ({ ...row, phase: "saldo" as const }));
  const balloons: PaymentRow[] = Array.from({ length: input.balloonCount }, (_, i) => ({
    installment_number: 0, installment_type: "balao", phase: "obras",
    due_date: calendarMonth(constructionFirstDue, (i + 1) * input.balloonFrequency - 1),
    amount: roundMoney(roundMoney(input.balloonTotal * (i + 1) / input.balloonCount) - roundMoney(input.balloonTotal * i / input.balloonCount)),
  }));
  const rows = [...entryRows, ...workRows, ...balanceRows, ...balloons].map((row, index) => ({ ...row, installment_number: index + 1 }));
  return validRows(rows) ? rows : [];
}
