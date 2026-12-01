import assert from "node:assert/strict";
import test from "node:test";
import { buildBrokerPlan, roundMoney, type PaymentRow } from "../src/lib/broker-payment-plan.ts";
import { policyEntryRate, policyMonthlyRate, type CommercialPolicy } from "../src/lib/commercial-policy.ts";
import { buildProposalPlan, getProposalPlanConfig, getProposalPlanPolicy, isProposalPlanDate, proposalPlanLabel, proposalPlanMinimumBalanceDate, type ProposalPlanInput } from "../src/lib/proposal-plans.ts";

const investorConfiguration = {
  enabled: true, down_payment_pct: 0.1, max_down_payment_installments: 6,
  construction_pct: 0.2, max_construction_installments: 24, allowed_terms: [120, 180],
  interest_rate_tiers: [{ max_installments: 120, monthly_interest_rate: 0.005 }, { max_installments: 180, monthly_interest_rate: 0.0075 }],
  construction_balloon_count: 4, construction_balloon_amount: 9600, construction_balloon_frequency_months: 6,
};
const policy: CommercialPolicy & { id: string; grace_months: number; indexer: string } = {
  id: "policy", indexer: "IPCA", monthly_interest_rate: 0.0033, max_installments: 180,
  min_down_payment_pct: 0, max_down_payment_installments: 6, down_payment_interest_rate: 0.0033,
  balloon_limit_pct: 0.4, balloon_frequency_months: 12, grace_months: 3,
  parameters: { proposal_plans: { flex: { enabled: true }, safra: { enabled: true }, investidor: investorConfiguration }, down_payment_options: [{ installments: 3, monthly_interest_rate: 0 }, { installments: 6, monthly_interest_rate: 0.0033 }] },
};
const investor: ProposalPlanInput = {
  commercialPlan: "investidor", salePrice: 396000, downPayment: 39600, downCount: 6,
  downDue: "2027-01-31", downRate: 0, downFrequencyDays: 30, months: 180, monthlyRate: 0.0075,
  method: "price", firstDue: "2029-01-31", graceMonths: 0,
  constructionTotal: 79200, constructionCount: 24, constructionFirstDue: "2027-01-31",
  balloonTotal: 0, balloonCount: 0, balloonFrequency: 6,
};
const sum = (rows: PaymentRow[]) => roundMoney(rows.reduce((amount, row) => amount + row.amount, 0));

test("old policies keep Flex available and never silently enable new modalities", () => {
  const legacy = { ...policy, parameters: undefined };
  assert.equal(getProposalPlanPolicy(legacy, "flex"), legacy);
  assert.equal(getProposalPlanPolicy(legacy, "safra"), undefined);
  assert.equal(getProposalPlanPolicy(legacy, "investidor"), undefined);
  assert.equal(proposalPlanLabel(null), "Plano Flex");
  assert.equal(getProposalPlanConfig(policy, "investidor")?.construction_pct, 0.2);
  assert.equal(getProposalPlanPolicy({ ...policy, parameters: { proposal_plans: { safra: { enabled: false } } } }, "safra"), undefined);
  assert.equal(getProposalPlanPolicy({ ...policy, parameters: { proposal_plans: { investidor: { enabled: true } } } }, "investidor"), undefined);
});

test("effective Investor policy comes from configuration and leaves the base policy unchanged", () => {
  const before = JSON.stringify(policy);
  const effective = getProposalPlanPolicy(policy, "investidor")!;
  assert.equal(effective.id, policy.id);
  assert.equal(effective.indexer, "IPCA");
  assert.equal(effective.min_down_payment_pct, 0.1);
  assert.equal(effective.max_down_payment_installments, 6);
  assert.equal(effective.grace_months, 0);
  assert.equal(effective.max_installments, 180);
  assert.equal(policyEntryRate(effective, 6), 0);
  assert.equal(policyMonthlyRate(effective, 120), 0.005);
  assert.equal(policyMonthlyRate(effective, 180), 0.0075);
  assert.deepEqual(effective.parameters?.allowed_terms, [120, 180]);
  assert.equal(JSON.stringify(policy), before);
  assert.equal(getProposalPlanPolicy(policy, "safra"), policy);
});

test("Flex delegates exactly, including existing dates, gradient and rounding", () => {
  for (const method of ["price", "sacoc"] as const) for (const rate of [0, 0.0033]) for (const balloons of [false, true]) {
    const input = { ...investor, commercialPlan: "flex" as const, method, downRate: rate, monthlyRate: rate, balloonTotal: balloons ? 100000.01 : 0, balloonCount: balloons ? 4 : 0, balloonFrequency: 12, graceMonths: 2 };
    assert.deepEqual(buildProposalPlan(input), buildBrokerPlan(input));
  }
});

test("Investor public reference: 10% entry, 20% works, 70% Price balance", () => {
  const rows = buildProposalPlan(investor);
  const entry = rows.filter(row => row.phase === "entrada");
  const works = rows.filter(row => row.phase === "obras");
  const balance = rows.filter(row => row.phase === "saldo");
  assert.equal(entry.length, 6);
  assert.equal(works.length, 24);
  assert.equal(balance.length, 180);
  assert.equal(sum(entry), 39600);
  assert.equal(sum(works), 79200);
  assert.equal(works[0].amount, 3300);
  assert.equal(balance[0].amount, 2811.55);
  assert.equal(works[1].due_date, "2027-02-28");
  assert.equal(works[13].due_date, "2028-02-29");
  assert.equal(works[23].due_date, "2028-12-31");
  assert.equal(balance[0].due_date, "2029-01-31");
  assert.deepEqual(rows.map(row => row.installment_number), Array.from({ length: rows.length }, (_, i) => i + 1));
});

test("Investor work balloons replace work payments without reducing the financed balance twice", () => {
  const ordinary = buildProposalPlan(investor);
  const rows = buildProposalPlan({ ...investor, balloonTotal: 38400, balloonCount: 4 });
  const workMonthly = rows.filter(row => row.installment_type === "reforco");
  const balloons = rows.filter(row => row.installment_type === "balao");
  assert.equal(workMonthly[0].amount, 1700);
  assert.deepEqual(balloons.map(row => row.amount), [9600, 9600, 9600, 9600]);
  assert.equal(sum([...workMonthly, ...balloons]), 79200);
  assert.equal(sum(rows), sum(ordinary));
  assert.deepEqual(rows.filter(row => row.phase === "saldo"), ordinary.filter(row => row.phase === "saldo"));
  assert.deepEqual(balloons.map(row => row.due_date), ["2027-06-30", "2027-12-31", "2028-06-30", "2028-12-31"]);
  assert.ok(rows.slice(0, 6).every(row => row.installment_type === "entrada"));
  assert.ok(rows.slice(6, 30).every(row => row.installment_type === "reforco"));
  assert.ok(rows.slice(30, 210).every(row => row.installment_type === "mensal"));
});

test("zero interest Investor arithmetic preserves every cent of all three stages", () => {
  const rows = buildProposalPlan({ ...investor, salePrice: 396000.03, downPayment: 39600.01, constructionTotal: 79200.01, balloonTotal: 38400.01, balloonCount: 4, monthlyRate: 0 });
  assert.equal(sum(rows), 396000.03);
  assert.equal(sum(rows.filter(row => row.phase === "obras")), 79200.01);
});

test("balance starts after both entry and works even when these phases overlap", () => {
  assert.equal(proposalPlanMinimumBalanceDate("2027-01-31", 6, 30, "2027-01-31", 2), "2027-07-30");
  assert.deepEqual(buildProposalPlan({ ...investor, firstDue: "2028-12-31" }), []);
  assert.deepEqual(buildProposalPlan({ ...investor, constructionFirstDue: "2027-01-30" }), []);
  assert.deepEqual(buildProposalPlan({ ...investor, constructionCount: 3, firstDue: "2027-04-30" }), []);
  assert.ok(buildProposalPlan({ ...investor, constructionCount: 3, firstDue: "2027-07-30" }).length > 0);
});

test("Safra custom annual dates stay within the financed term and preserve amounts", () => {
  const input: ProposalPlanInput = { ...investor, commercialPlan: "safra", firstDue: "2027-07-31", months: 24, downRate: 0.0033, monthlyRate: 0.0033, balloonTotal: 79200, balloonCount: 2, balloonFrequency: 12, firstBalloonDue: "2027-10-31" };
  const rows = buildProposalPlan(input);
  assert.deepEqual(rows.filter(row => row.installment_type === "balao").map(row => row.due_date), ["2027-10-31", "2028-10-31"]);
  assert.ok(rows.filter(row => row.installment_type === "balao").every(row => row.phase === "safra"));
  assert.deepEqual(rows.map(row => row.amount), buildBrokerPlan(input).map(row => row.amount));
  assert.deepEqual(buildProposalPlan({ ...input, method: "sacoc" }), [], "Safra must only accept Price");
  assert.deepEqual(buildProposalPlan({ ...input, firstBalloonDue: "2027-07-30" }), []);
  assert.deepEqual(buildProposalPlan({ ...input, firstBalloonDue: "2028-07-31" }), []);
  assert.equal(sum(rows.filter(row => row.installment_type === "balao")), 79200);
});

test("Safra dates use real first and last monthly payment after any inherited grace", () => {
  const input: ProposalPlanInput = { ...investor, commercialPlan: "safra", firstDue: "2027-07-31", months: 24, graceMonths: 2, balloonTotal: 79200, balloonCount: 2, balloonFrequency: 12, firstBalloonDue: "2027-09-30" };
  assert.ok(buildProposalPlan(input).length > 0);
  assert.deepEqual(buildProposalPlan({ ...input, firstBalloonDue: "2027-08-31" }), []);
});

test("invalid intermediate inputs never produce misleading Investor schedules", () => {
  assert.equal(isProposalPlanDate("2027-02-29"), false);
  assert.equal(isProposalPlanDate("2028-02-29"), true);
  for (const patch of [
    { constructionTotal: NaN }, { constructionCount: 0 }, { constructionCount: 1e9 },
    { constructionFirstDue: "2027-02-30" }, { salePrice: Infinity }, { monthlyRate: NaN },
    { balloonTotal: 79200.01, balloonCount: 4 }, { balloonTotal: 38400, balloonCount: 0 },
    { balloonTotal: 38400, balloonCount: 4, constructionCount: 23 },
    { downRate: 0.0033 }, { graceMonths: 1 }, { method: "sacoc" as const },
  ]) assert.deepEqual(buildProposalPlan({ ...investor, ...patch }), [], JSON.stringify(patch));
});
