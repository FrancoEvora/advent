import test from "node:test";
import assert from "node:assert/strict";
import { suggestSmartPayments, type SmartPaymentRequest, type SmartPaymentPolicy } from "../src/lib/smart-payment.ts";
import { buildProposalPlan } from "../src/lib/proposal-plans.ts";

export const policy: SmartPaymentPolicy = {
  min_down_payment_pct: 0, max_installments: 240, monthly_interest_rate: .006,
  max_down_payment_installments: 6, down_payment_interest_rate: 0, down_payment_frequency_days: 30,
  balloon_frequency_months: 12, balloon_limit_pct: .4, allow_down_payment_installments: true, grace_months: 0,
  parameters: { proposal_calculation_version: 2, annual_balloon_max_count: 8,
    interest_rate_tiers: [{ max_installments: 240, monthly_interest_rate: .006 }],
    down_payment_options: [{ installments: 6, monthly_interest_rate: 0 }],
    proposal_plans: {
      flex: { enabled: true, balloon_interest_mode: "compound_monthly", entry_discount_max_pct: .1, entry_discount_max_installments: 6 },
      safra: { enabled: true, max_discount_pct: .1, max_balloon_count: 4 },
      a_vista: { enabled: true, discount_pct: .18 },
      investidor: { enabled: true, down_payment_pct: .1, max_down_payment_installments: 6, construction_pct: .2,
        max_construction_installments: 24, allowed_terms: [120, 180],
        interest_rate_tiers: [{ max_installments: 120, monthly_interest_rate: .006 }, { max_installments: 180, monthly_interest_rate: .006 }],
        construction_balloon_count: 4, construction_balloon_amount: 9600, construction_balloon_frequency_months: 6,
        construction_discount_max_pct: .1, entry_discount_max_pct: .1, entry_discount_max_installments: 6, construction_start_rule: "after_entry" },
    } },
};
export const request: SmartPaymentRequest = { policy, baseAmount: 396000, targetMonthly: 2500, date: "2027-01-31", allowBalloons: true };

test("three different options match actual manual schedules, rates, discounts and target", () => {
  const result = suggestSmartPayments(request);
  assert.equal(result.alternatives.length, 3);
  assert.equal(new Set(result.alternatives.map(option => JSON.stringify(option.rows))).size, 3);
  for (const option of result.alternatives) {
    assert.deepEqual(option.rows, buildProposalPlan(option.input));
    assert.ok(option.meetsTarget);
    assert.ok(option.recurringMaximum <= request.targetMonthly);
    assert.equal(option.input.monthlyRate, .006);
    assert.ok(option.months <= (option.commercialPlan === "investidor" ? 180 : 240));
    const lastEntry = option.rows.filter(row => row.installment_type === "entrada").map(row => row.due_date).sort().at(-1);
    if (lastEntry) assert.ok(option.rows.filter(row => row.installment_type !== "entrada").every(row => row.due_date > lastEntry));
    assert.ok(option.peakMonth >= option.recurringMaximum);
  }
});

test("entry and balloon caps include the actual discounts and balloon interest", () => {
  const result = suggestSmartPayments({ ...request, maxEntryTotal: 40000, maxBalloonPayment: 10000 });
  assert.ok(result.alternatives.length);
  for (const option of result.alternatives) {
    assert.ok(option.entryTotal <= 40000);
    assert.ok(option.rows.filter(row => row.installment_type === "balao").every(row => row.amount <= 10000));
  }
});

test("zero entry and no balloons return an explicitly above-target nearest option", () => {
  const result = suggestSmartPayments({ ...request, targetMonthly: 500, maxEntryTotal: 0, allowBalloons: false });
  assert.equal(result.alternatives.length, 1);
  assert.equal(result.alternatives[0].entryTotal, 0);
  assert.equal(result.alternatives[0].balloonCount, 0);
  assert.equal(result.alternatives[0].months, 240);
  assert.equal(result.alternatives[0].meetsTarget, false);
  assert.match(result.message, /não foi alcançada/);
});

test("constructor accounts for works and financing, with no SACOC or term over 180", () => {
  const constructor = structuredClone(policy);
  (constructor.parameters!.proposal_plans as Record<string, { enabled: boolean }>).flex.enabled = false;
  const result = suggestSmartPayments({ ...request, policy: constructor, targetMonthly: 2800, maxEntryTotal: 40000, maxBalloonPayment: 10000 });
  assert.ok(result.alternatives.length);
  for (const option of result.alternatives) {
    assert.equal(option.commercialPlan, "investidor");
    assert.equal(option.input.method, "price");
    assert.ok(option.months <= 180);
    assert.ok(option.constructionMaximum <= 2800);
    assert.ok(option.monthly <= 2800);
    assert.ok(option.balloonMaximum <= 10000);
    const lastWorks = option.rows.filter(row => row.installment_type === "reforco").map(row => row.due_date).sort().at(-1)!;
    assert.ok(option.rows.filter(row => row.installment_type === "mensal").every(row => row.due_date > lastWorks));
  }
});

test("zero interest and legacy policies still use the shared engine", () => {
  const legacy = { ...policy, parameters: {}, monthly_interest_rate: 0, min_down_payment_pct: .1, max_installments: 120 };
  const result = suggestSmartPayments({ ...request, policy: legacy, allowBalloons: false, targetMonthly: 3000 });
  assert.ok(result.alternatives.length);
  for (const option of result.alternatives) {
    assert.equal(option.input.monthlyRate, 0);
    assert.ok(option.downPercent >= 10);
    assert.ok(option.months <= 120);
    assert.equal(option.balloonCount, 0);
    assert.ok(option.recurringMaximum <= 3000);
  }
});

test("invalid, inactive, expired, unavailable monthly plans fail closed", () => {
  for (const patch of [{ targetMonthly: 0 }, { targetMonthly: NaN }, { baseAmount: Infinity }, { maxEntryTotal: -1 }, { maxBalloonPayment: -1 }, { date: "2027-02-31" }, { policy: undefined }, { policy: { ...policy, active: false } }, { policy: { ...policy, valid_until: "2027-01-01" } }, { policy: { ...policy, valid_from: "2027-02-01" } }]) {
    assert.equal(suggestSmartPayments({ ...request, ...patch }).alternatives.length, 0);
  }
  const noMonthly = structuredClone(policy);
  for (const code of ["flex", "investidor"]) (noMonthly.parameters!.proposal_plans as Record<string, { enabled: boolean }>)[code].enabled = false;
  assert.equal(suggestSmartPayments({ ...request, policy: noMonthly }).alternatives.length, 0);
});

test("zero budget for balloons really excludes all extra payments", () => {
  const result = suggestSmartPayments({ ...request, maxBalloonPayment: 0 });
  assert.ok(result.alternatives.length);
  assert.ok(result.alternatives.every(option => option.balloonCount === 0));
});
