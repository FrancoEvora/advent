import type { CommercialPolicy } from "./commercial-policy";

type ScopedPolicy = CommercialPolicy & { project_id?: string };
type PolicyUnit = { project_id: string; block_code?: string };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Resolve the selected unit before selecting Flex/Construtor or calculating a quote. */
export function policyForUnit<T extends ScopedPolicy>(policy: T | undefined, unit: PolicyUnit | undefined): T | undefined {
  if (!policy || !unit || policy.project_id !== unit.project_id) return policy;
  const block = unit.block_code?.trim().toUpperCase();
  const overrides = policy.parameters?.block_interest_rates;
  const rate = block && record(overrides) ? overrides[block] : undefined;
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate > 0.1) return policy;
  const tiers = (values: unknown, fallback: number) => Array.isArray(values)
    ? values.map(tier => record(tier) ? { ...tier, monthly_interest_rate: rate } : tier)
    : [{ max_installments: fallback, monthly_interest_rate: rate }];
  const parameters = { ...policy.parameters };
  parameters.interest_rate_tiers = tiers(parameters.interest_rate_tiers, policy.max_installments);
  if (record(parameters.proposal_plans) && record(parameters.proposal_plans.investidor)) {
    const investor = parameters.proposal_plans.investidor;
    parameters.proposal_plans = { ...parameters.proposal_plans, investidor: {
      ...investor, interest_rate_tiers: tiers(investor.interest_rate_tiers, policy.max_installments),
    } };
  }
  parameters.applied_block_interest_rate = { block_code: block, monthly_interest_rate: rate };
  // Entry, works, Safra and cash keep their own interest-free rules.
  return { ...policy, monthly_interest_rate: rate, parameters };
}
