import assert from "node:assert/strict";
import test from "node:test";
import { policyForUnit } from "../src/lib/unit-commercial-policy.ts";
import { policyEntryRate, policyMonthlyRate } from "../src/lib/commercial-policy.ts";
import { getProposalPlanPolicy } from "../src/lib/proposal-plans.ts";
import { suggestSmartPayments } from "../src/lib/smart-payment.ts";
import { pricingV2Policy } from "./fixtures/proposal-pricing-v2.mjs";

const policy = { ...pricingV2Policy, parameters: { ...pricingV2Policy.parameters, block_interest_rates: { C: .003 } } };
const unit = { project_id: "project", block_code: "C" };

test("quadra C uses 0.3% for all Flex and Construtor terms without mutating the shared policy", () => {
  const original = JSON.stringify(policy);
  const effective = policyForUnit(policy, unit)!;
  for (const plan of ["flex", "investidor"] as const) {
    const configured = getProposalPlanPolicy(effective, plan)!;
    for (const months of [120, 180, 240]) assert.equal(policyMonthlyRate(configured, months), .003);
  }
  assert.equal(JSON.stringify(policy), original);
  assert.deepEqual(effective.parameters.applied_block_interest_rate, { block_code: "C", monthly_interest_rate: .003 });
  assert.equal(policyEntryRate(effective, 6), policyEntryRate(policy, 6));
  for (const plan of ["safra", "a_vista"] as const) assert.equal(getProposalPlanPolicy(effective, plan)!.monthly_interest_rate, 0);
});

test("another block, project or invalid override retains its original terms", () => {
  for (const selected of [undefined, { ...unit, block_code: "A" }, { ...unit, project_id: "other" }]) {
    assert.equal(policyForUnit(policy, selected), policy);
  }
  for (const value of [null, "0.003", -1, .101, Infinity]) {
    const invalid = { ...policy, parameters: { ...policy.parameters, block_interest_rates: { C: value } } };
    assert.equal(policyForUnit(invalid, unit), invalid);
  }
  assert.equal(policyForUnit(policy, { ...unit, block_code: " c " })!.monthly_interest_rate, .003);
});

test("target-payment alternatives use the block rate in every actual schedule", () => {
  const effective = policyForUnit(policy, unit)!;
  const result = suggestSmartPayments({ policy: effective, baseAmount: 396000, targetMonthly: 2500, date: "2027-01-31", allowBalloons: true });
  assert.ok(result.alternatives.length > 0);
  for (const alternative of result.alternatives) {
    assert.equal(alternative.input.monthlyRate, .003);
    const monthly = alternative.rows.find(row => row.installment_type === "mensal")!;
    const input = alternative.input;
    const principal = input.salePrice - input.downPayment - (alternative.commercialPlan === "investidor" ? input.constructionTotal || 0 : input.balloonTotal);
    const expected = Math.round(principal * .003 / (1 - Math.pow(1.003, -alternative.months)) * 100) / 100;
    assert.equal(monthly.amount, expected);
  }
});
