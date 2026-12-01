import assert from "node:assert/strict";
import test from "node:test";
import { buildBrokerPlan, roundMoney, type PaymentRow } from "../src/lib/broker-payment-plan.ts";
import { interestTiers, policyEntryRate, policyMonthlyRate, type CommercialPolicy } from "../src/lib/commercial-policy.ts";
import { buildProposalPlan, getProposalPlanConfig, getProposalPlanPolicy, isProposalPlanDate, proposalPlanLabel, proposalPlanMinimumBalanceDate, proposalPlanDefaultSafraDate, quoteProposalPlan, proposalPercentageAmount, type ProposalPlanInput } from "../src/lib/proposal-plans.ts";

const investorConfiguration = {
  enabled: true, down_payment_pct: 0.1, max_down_payment_installments: 6,
  construction_pct: 0.2, max_construction_installments: 24, allowed_terms: [120, 180],
  interest_rate_tiers: [{ max_installments: 120, monthly_interest_rate: 0.005 }, { max_installments: 180, monthly_interest_rate: 0.0075 }],
  construction_balloon_count: 4, construction_balloon_amount: 9600, construction_balloon_frequency_months: 6,
};
const policy: CommercialPolicy & { id: string; grace_months: number; indexer: string; allow_down_payment_installments: boolean } = {
  id: "policy", indexer: "IPCA", monthly_interest_rate: 0.0033, max_installments: 180,
  min_down_payment_pct: 0, max_down_payment_installments: 6, down_payment_interest_rate: 0.0033,
  balloon_limit_pct: 0.4, balloon_frequency_months: 12, grace_months: 3, allow_down_payment_installments: true,
  parameters: { proposal_plans: { flex: { enabled: true }, safra: { enabled: true }, investidor: investorConfiguration }, down_payment_options: [{ installments: 3, monthly_interest_rate: 0 }, { installments: 6, monthly_interest_rate: 0.0033 }] },
};
const investor: ProposalPlanInput = {
  commercialPlan: "investidor", salePrice: 396000, downPayment: 39600, downCount: 6,
  downDue: "2027-01-31", downRate: 0, downFrequencyDays: 30, months: 180, monthlyRate: 0.0075,
  method: "price", firstDue: "2029-01-31", graceMonths: 0,
  constructionTotal: 79200, constructionCount: 24, constructionFirstDue: "2027-01-31",
  balloonTotal: 0, balloonCount: 0, balloonFrequency: 6,
};
const safra: ProposalPlanInput = {
  commercialPlan: "safra", salePrice: 396000, downPayment: 39600, downCount: 1,
  downDue: "2027-01-31", downRate: 0, downFrequencyDays: 30, months: 0, monthlyRate: 0,
  method: "price", firstDue: "", graceMonths: 0,
  balloonTotal: 356400, balloonCount: 4, balloonFrequency: 12, firstBalloonDue: "2028-01-31",
};
const sum = (rows: PaymentRow[]) => roundMoney(rows.reduce((amount, row) => amount + row.amount, 0));
const policyV2: typeof policy = {
  ...policy, max_installments: 240, monthly_interest_rate: 0.0085,
  parameters: {
    ...policy.parameters, proposal_calculation_version: 2,
    interest_rate_tiers: [{ max_installments: 120, monthly_interest_rate: 0.005 }, { max_installments: 180, monthly_interest_rate: 0.0075 }, { max_installments: 240, monthly_interest_rate: 0.0085 }],
    proposal_plans: {
      flex: { enabled: true, balloon_interest_mode: "compound_monthly" },
      safra: { enabled: true, max_discount_pct: 0.1, max_balloon_count: 4 },
      a_vista: { enabled: true, discount_pct: 0.18 },
      investidor: { ...investorConfiguration, allowed_terms: [120, 180, 240], construction_discount_max_pct: 0.1,
        interest_rate_tiers: [...investorConfiguration.interest_rate_tiers, { max_installments: 240, monthly_interest_rate: 0.0085 }] },
    },
  },
};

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
});

test("effective Safra policy requires a single entry and removes all inherited interest and monthly financing", () => {
  const before = JSON.stringify(policy);
  const effective = getProposalPlanPolicy(policy, "safra")!;
  assert.equal(effective.id, policy.id);
  assert.equal(effective.indexer, "IPCA");
  assert.equal(effective.min_down_payment_pct, policy.min_down_payment_pct);
  assert.equal(effective.max_down_payment_installments, 1);
  assert.equal(effective.allow_down_payment_installments, false);
  assert.deepEqual(effective.parameters?.down_payment_options, [{ installments: 1, monthly_interest_rate: 0 }]);
  assert.equal(effective.down_payment_interest_rate, 0);
  assert.equal(effective.monthly_interest_rate, 0);
  assert.equal(effective.max_installments, 0);
  assert.equal(effective.grace_months, 0);
  assert.equal(effective.balloon_frequency_months, 12);
  assert.equal(effective.balloon_limit_pct, 1);
  assert.equal(effective.parameters?.annual_balloon_max_count, 4);
  assert.deepEqual(interestTiers(effective), []);
  assert.deepEqual(effective.parameters?.allowed_terms, []);
  for (let count = 1; count <= effective.max_down_payment_installments; count++) assert.equal(policyEntryRate(effective, count), 0);
  assert.equal(policyMonthlyRate(effective, 0), 0);
  assert.equal(JSON.stringify(policy), before);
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

test("Safra consists only of entry and up to four annual balloons without interest", () => {
  for (const count of [1, 2, 3, 4]) {
    const rows = buildProposalPlan({ ...safra, balloonCount: count });
    const entry = rows.filter(row => row.installment_type === "entrada");
    const balloons = rows.filter(row => row.installment_type === "balao");
    assert.equal(rows.length, 1 + count);
    assert.ok(rows.length <= 5);
    assert.equal(sum(entry), 39600);
    assert.equal(sum(balloons), 356400);
    assert.equal(sum(rows), 396000);
    assert.ok(entry.every(row => row.phase === "entrada" && row.amount === 39600));
    assert.ok(balloons.every(row => row.phase === "safra" && row.amount === 356400 / count));
    assert.equal(rows.filter(row => row.installment_type === "mensal" || row.installment_type === "reforco").length, 0);
    assert.deepEqual(balloons.map(row => row.due_date), ["2028-01-31", "2029-01-31", "2030-01-31", "2031-01-31"].slice(0, count));
    assert.deepEqual(rows.map(row => row.installment_number), Array.from({ length: rows.length }, (_, i) => i + 1));
  }
});

test("Safra rounded entry and annual balances preserve the sale price to the cent", () => {
  for (const count of [1, 2, 3, 4]) {
    const rows = buildProposalPlan({ ...safra, salePrice: 396000.03, downPayment: 39600.01, balloonTotal: 356400.02, balloonCount: count });
    assert.equal(sum(rows), 396000.03);
    assert.equal(sum(rows.filter(row => row.installment_type === "entrada")), 39600.01);
    assert.equal(sum(rows.filter(row => row.installment_type === "balao")), 356400.02);
    assert.ok(rows.every(row => row.amount >= 0 && roundMoney(row.amount) === row.amount));
  }
});

test("Safra first balloon respects the last entry, with no invented maximum first date", () => {
  assert.equal(proposalPlanMinimumBalanceDate(safra.downDue, safra.downCount, safra.downFrequencyDays), "2027-02-28");
  assert.equal(proposalPlanDefaultSafraDate(safra.downDue, safra.downCount, safra.downFrequencyDays), "2028-01-31");
  assert.equal(proposalPlanDefaultSafraDate("2027-01-31", 2, 30), "2028-02-28");
  assert.equal(proposalPlanDefaultSafraDate("2027-01-31", 2, 15), "2028-02-15");
  assert.equal(proposalPlanDefaultSafraDate("2027-02-30", 1, 30), "");
  assert.deepEqual(buildProposalPlan({ ...safra, firstBalloonDue: "2027-02-27" }), []);
  assert.ok(buildProposalPlan({ ...safra, firstBalloonDue: "2027-02-28" }).length > 0);
  const distant = buildProposalPlan({ ...safra, firstBalloonDue: "2067-11-30", firstDue: "2027-07-30" });
  assert.equal(distant.at(-1)?.due_date, "2070-11-30");
  assert.equal(sum(distant), 396000);
});

test("Safra annual dates stay anchored through leap years and ignore the unused monthly date", () => {
  const rows = buildProposalPlan({ ...safra, firstBalloonDue: "2028-02-29", firstDue: "1999-01-01" });
  assert.deepEqual(rows.filter(row => row.installment_type === "balao").map(row => row.due_date), ["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28"]);
  assert.deepEqual(buildProposalPlan({ ...safra, firstDue: "" }), buildProposalPlan({ ...safra, firstDue: "2040-01-01" }));
});

test("zero entry normalizes its date reference to one installment, and full entry has no balloons", () => {
  const zeroEntry = { ...safra, downPayment: 0, downCount: 6, balloonTotal: 396000, firstBalloonDue: "2027-02-28" };
  const rows = buildProposalPlan(zeroEntry);
  assert.deepEqual(rows, buildProposalPlan({ ...zeroEntry, downCount: 1 }));
  assert.equal(rows.length, 4);
  assert.ok(rows.every(row => row.installment_type === "balao"));
  assert.equal(sum(rows), 396000);
  const fullEntry = buildProposalPlan({ ...safra, downPayment: 396000, balloonTotal: 0, balloonCount: 0, firstBalloonDue: undefined });
  assert.equal(fullEntry.length, 1);
  assert.ok(fullEntry.every(row => row.installment_type === "entrada"));
  assert.equal(sum(fullEntry), 396000);
});

test("Safra rejects monthly payments, interest, SACOC and incomplete or overlong balloon schedules", () => {
  for (const patch of [
    { months: 1 }, { months: 120 }, { monthlyRate: 0.0033 }, { downRate: 0.0033 },
    { graceMonths: 1 }, { method: "sacoc" as const }, { balloonCount: 5 }, { balloonCount: 0 },
    { balloonCount: NaN }, { balloonFrequency: 6 }, { balloonTotal: 356399.99 }, { balloonTotal: 356400.01 },
    { firstBalloonDue: undefined }, { firstBalloonDue: "2027-02-29" }, { downCount: 0 }, { downCount: 2 }, { downCount: 6 },
    { downCount: 1e9 }, { salePrice: Infinity }, { downPayment: NaN },
    { downPayment: 396000, balloonTotal: 0, balloonCount: 1 },
  ]) assert.deepEqual(buildProposalPlan({ ...safra, ...patch }), [], JSON.stringify(patch));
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

test("commercial quote versioning leaves all pre-existing discounts and Flex schedules unchanged", () => {
  const oldFlex = quoteProposalPlan({ baseAmount: 396000.03, commercialPlan: "flex", policy })!;
  assert.equal(oldFlex.calculation_version, 1);
  assert.equal(oldFlex.discount_amount, 0);
  assert.equal(oldFlex.net_amount, oldFlex.base_amount);
  assert.equal(oldFlex.balloon_interest_mode, "none");
  const input = { ...investor, commercialPlan: "flex" as const, salePrice: oldFlex.net_amount, balloonTotal: 80000.03, balloonCount: 2, balloonFrequency: 12 };
  assert.deepEqual(buildProposalPlan({ ...input, commercialQuote: oldFlex }), buildBrokerPlan(input));
  assert.equal(quoteProposalPlan({ baseAmount: 396000, commercialPlan: "safra", balloonCount: 1, policy })?.discount_amount, 0);
  assert.equal(quoteProposalPlan({ baseAmount: 396000, commercialPlan: "investidor", constructionCount: 1, policy })?.discount_amount, 0);
  assert.equal(quoteProposalPlan({ baseAmount: 396000, commercialPlan: "a_vista", policy }), undefined);
  assert.equal(getProposalPlanPolicy(policy, "a_vista"), undefined);
});

test("cash quotation applies 18% once and generates one interest-free payment without an indexer", () => {
  const commercialQuote = quoteProposalPlan({ baseAmount: 396000, commercialPlan: "a_vista", policy: policyV2 })!;
  assert.equal(commercialQuote.calculation_version, 2);
  assert.equal(commercialQuote.discount_rate, 0.18);
  assert.equal(commercialQuote.discount_amount, 71280);
  assert.equal(commercialQuote.net_amount, 324720);
  const input: ProposalPlanInput = { ...safra, commercialPlan: "a_vista", commercialQuote,
    salePrice: commercialQuote.net_amount, downPayment: commercialQuote.net_amount,
    balloonTotal: 0, balloonCount: 0, firstBalloonDue: undefined };
  assert.deepEqual(buildProposalPlan(input), [{ installment_number: 1, installment_type: "entrada", phase: "entrada", due_date: "2027-01-31", amount: 324720 }]);
  const effective = getProposalPlanPolicy(policyV2, "a_vista")!;
  assert.equal(effective.indexer, null);
  assert.equal(effective.min_down_payment_pct, 1);
  assert.equal(effective.max_down_payment_installments, 1);
  assert.equal(effective.max_installments, 0);
  assert.equal(effective.monthly_interest_rate, 0);
  assert.equal(effective.down_payment_interest_rate, 0);
  assert.equal(proposalPlanLabel("a_vista"), "Pagamento à vista");
  for (const patch of [{ salePrice: 396000 }, { salePrice: 266270.4 }, { downPayment: 324719.99 },
    { commercialQuote: undefined }, { downCount: 2 }, { months: 1 }, { monthlyRate: 0.005 },
    { downRate: 0.005 }, { graceMonths: 1 }, { balloonTotal: 1, balloonCount: 1 }, { method: "sacoc" as const }]) {
    assert.deepEqual(buildProposalPlan({ ...input, ...patch }), [], JSON.stringify(patch));
  }
});

test("Safra discounts are linear across one to four annual balloons with exact cent totals", () => {
  for (const [count, discount, net] of [[1, 39600, 356400.03], [2, 26400, 369600.03], [3, 13200, 382800.03], [4, 0, 396000.03]]) {
    const commercialQuote = quoteProposalPlan({ baseAmount: 396000.03, commercialPlan: "safra", balloonCount: count, policy: policyV2 })!;
    assert.equal(commercialQuote.discount_rate, 0.1 * (4 - count) / 3);
    assert.equal(commercialQuote.discount_amount, discount);
    assert.equal(commercialQuote.net_amount, net);
    const down = roundMoney(net * 0.1);
    const rows = buildProposalPlan({ ...safra, commercialQuote, salePrice: net, downPayment: down,
      balloonCount: count, balloonTotal: roundMoney(net - down) });
    assert.equal(sum(rows), net);
    assert.equal(rows.length, count + 1);
    assert.ok(rows.every(row => row.installment_type === "entrada" || row.installment_type === "balao"));
    assert.equal(sum(rows.filter(row => row.phase === "safra")), roundMoney(net - down));
  }
  for (const count of [0, 5, 1.5, NaN]) assert.equal(quoteProposalPlan({ baseAmount: 396000, commercialPlan: "safra", balloonCount: count, policy: policyV2 }), undefined);
  const commercialQuote = quoteProposalPlan({ baseAmount: 396000, commercialPlan: "safra", balloonCount: 1, policy: policyV2 })!;
  assert.deepEqual(buildProposalPlan({ ...safra, commercialQuote, salePrice: commercialQuote.net_amount,
    downPayment: commercialQuote.net_amount, balloonCount: 0, balloonTotal: 0 }), []);
});

test("discount percentages round only monetary results, including exact half-cent boundaries", () => {
  const cases = [
    { base: 0.05, count: 1, discount: 0.01 },
    { base: 0.15, count: 1, discount: 0.02 },
    { base: 0.45, count: 3, discount: 0.02 },
    { base: 0.75, count: 2, discount: 0.05 },
    { base: 100.05, count: 1, discount: 10.01 },
  ];
  for (const { base, count, discount } of cases) {
    const quote = quoteProposalPlan({ baseAmount: base, commercialPlan: "safra", balloonCount: count, policy: policyV2 })!;
    assert.equal(quote.discount_amount, discount, `${base}/${count}`);
    assert.equal(roundMoney(quote.net_amount + quote.discount_amount), quote.base_amount);
  }
  assert.equal(quoteProposalPlan({ baseAmount: 0.25, commercialPlan: "a_vista", policy: policyV2 })?.discount_amount, 0.05);
});

test("Investor discounts only the construction amount and preserves entry and financed principal", () => {
  const base = 396000.03, down = 39600;
  const ordinary = buildProposalPlan({ ...investor, salePrice: base, downPayment: down, constructionTotal: 79200.01 });
  for (const [count, discount, works] of [[1, 7920, 71280.01], [2, 7575.65, 71624.36], [12, 4132.17, 75067.84], [23, 344.35, 78855.66], [24, 0, 79200.01]]) {
    const commercialQuote = quoteProposalPlan({ baseAmount: base, commercialPlan: "investidor", constructionCount: count, policy: policyV2 })!;
    assert.equal(commercialQuote.construction_base_amount, 79200.01);
    assert.equal(commercialQuote.construction_discount_rate, 0.1 * (24 - count) / 23);
    assert.equal(commercialQuote.construction_discount_amount, discount);
    assert.equal(commercialQuote.discount_amount, discount);
    assert.equal(commercialQuote.construction_net_amount, works);
    assert.equal(commercialQuote.net_amount, roundMoney(base - discount));
    const rows = buildProposalPlan({ ...investor, commercialQuote, salePrice: commercialQuote.net_amount,
      downPayment: down, constructionTotal: works, constructionCount: count });
    assert.equal(sum(rows.filter(row => row.phase === "entrada")), down);
    assert.equal(sum(rows.filter(row => row.phase === "obras")), works);
    assert.deepEqual(rows.filter(row => row.phase === "saldo").map(({ amount, due_date }) => ({ amount, due_date })),
      ordinary.filter(row => row.phase === "saldo").map(({ amount, due_date }) => ({ amount, due_date })));
    assert.equal(roundMoney(commercialQuote.net_amount - down - works), 277200.02);
    if (count < 24) assert.deepEqual(buildProposalPlan({ ...investor, commercialQuote, constructionCount: count,
      downPayment: down, salePrice: base, constructionTotal: 79200.01 }), []);
  }
});

test("24 construction installments retain the optional balloons without double-counting discounts", () => {
  const commercialQuote = quoteProposalPlan({ baseAmount: 396000, commercialPlan: "investidor", constructionCount: 24, policy: policyV2 })!;
  const input = { ...investor, commercialQuote, salePrice: commercialQuote.net_amount,
    constructionTotal: commercialQuote.construction_net_amount, balloonTotal: 38400, balloonCount: 4 };
  const rows = buildProposalPlan(input);
  assert.equal(commercialQuote.discount_amount, 0);
  assert.equal(sum(rows.filter(row => row.phase === "obras")), 79200);
  assert.deepEqual(rows.filter(row => row.installment_type === "balao").map(row => row.amount), [9600, 9600, 9600, 9600]);
});

test("240-month financing selects 0.85% for both Flex and Investor while old policies keep their term limit", () => {
  const flex = getProposalPlanPolicy(policyV2, "flex")!;
  const effectiveInvestor = getProposalPlanPolicy(policyV2, "investidor")!;
  for (const effective of [flex, effectiveInvestor]) {
    assert.equal(effective.max_installments, 240);
    assert.equal(policyMonthlyRate(effective, 240), 0.0085);
    assert.equal(policyMonthlyRate(effective, 241), 0);
  }
  assert.deepEqual(effectiveInvestor.parameters?.allowed_terms, [120, 180, 240]);
  assert.equal(getProposalPlanPolicy(policy, "investidor")?.max_installments, 180);
  const commercialQuote = quoteProposalPlan({ baseAmount: 396000, commercialPlan: "investidor", constructionCount: 24, policy: policyV2 })!;
  const rows = buildProposalPlan({ ...investor, commercialQuote, months: 240, monthlyRate: policyMonthlyRate(effectiveInvestor, 240) });
  assert.equal(rows.filter(row => row.phase === "saldo").length, 240);
});

test("version 2 Flex capitalizes each balloon principal at the selected monthly rate", () => {
  const commercialQuote = quoteProposalPlan({ baseAmount: 396000, commercialPlan: "flex", policy: policyV2 })!;
  const input: ProposalPlanInput = { ...investor, commercialPlan: "flex", commercialQuote,
    months: 240, monthlyRate: 0.0085, balloonTotal: 80000.03, balloonCount: 2, balloonFrequency: 12 };
  const rows = buildProposalPlan(input);
  const balloons = rows.filter(row => row.installment_type === "balao");
  assert.deepEqual(balloons.map(row => row.principal_amount), [40000.02, 40000.01]);
  assert.deepEqual(balloons.map(row => row.amount), [44276.27, 49009.67]);
  assert.deepEqual(balloons.map(row => row.interest_amount), [4276.25, 9009.66]);
  const legacy = buildBrokerPlan(input);
  assert.deepEqual(rows.filter(row => row.installment_type !== "balao"), legacy.filter(row => row.installment_type !== "balao"));
  assert.deepEqual(legacy.filter(row => row.installment_type === "balao").map(row => row.amount), [40000.02, 40000.01]);
  const grace = buildProposalPlan({ ...input, graceMonths: 2 }).filter(row => row.installment_type === "balao");
  assert.deepEqual(grace.map(row => row.amount), balloons.map(row => row.amount));
  assert.deepEqual(grace.map(row => row.due_date), ["2030-02-28", "2031-02-28"]);
  const sacoc = buildProposalPlan({ ...input, method: "sacoc" });
  assert.deepEqual(sacoc.filter(row => row.installment_type === "balao"), balloons);
  assert.notEqual(sacoc.find(row => row.installment_type === "mensal")?.amount, rows.find(row => row.installment_type === "mensal")?.amount);
});

test("versioned Flex with zero interest preserves each cent and rejects balloons beyond the financing term", () => {
  const commercialQuote = quoteProposalPlan({ baseAmount: 100.03, commercialPlan: "flex", policy: policyV2 })!;
  const input: ProposalPlanInput = { ...safra, commercialPlan: "flex", commercialQuote, salePrice: 100.03,
    downPayment: 10.01, months: 48, firstDue: "2027-02-28", balloonTotal: 30.01, balloonCount: 4 };
  const rows = buildProposalPlan(input);
  assert.equal(sum(rows), 100.03);
  assert.ok(rows.filter(row => row.installment_type === "balao").every(row => row.interest_amount === 0 && row.principal_amount === row.amount));
  assert.deepEqual(buildProposalPlan({ ...input, months: 47 }), []);
});

test("version 2 balloon capitalization matches PostgreSQL decimal rounding at large accepted values", () => {
  const commercialQuote = quoteProposalPlan({ baseAmount: 400000000, commercialPlan: "flex", policy: policyV2 })!;
  const rows = buildProposalPlan({ ...investor, commercialPlan: "flex", commercialQuote,
    salePrice: 400000000, downPayment: 40000000, months: 240, monthlyRate: 0.0085,
    balloonTotal: 122935558.56, balloonCount: 4, balloonFrequency: 12 });
  const fourth = rows.filter(row => row.installment_type === "balao")[3];
  // Independent reference: round(30733889.64::numeric * power(1.0085::numeric, 48), 2).
  assert.equal(fourth.principal_amount, 30733889.64);
  assert.equal(fourth.amount, 46138221.52);
  assert.equal(fourth.interest_amount, 15404331.88);
});

test("version 2 percentages and cumulative shares match PostgreSQL half-cent boundaries without changing legacy rows", () => {
  assert.equal(proposalPercentageAmount(400000.35, 10), 40000.04);
  assert.equal(proposalPercentageAmount(400000.35, 40), 160000.14);
  assert.equal(proposalPercentageAmount(0, 10), 0);
  assert.ok(Number.isNaN(proposalPercentageAmount(NaN, 10)));
  assert.ok(Number.isNaN(proposalPercentageAmount(100, 101)));
  const commercialQuote = quoteProposalPlan({ baseAmount: 399000.10, commercialPlan: "safra", balloonCount: 4, policy: policyV2 })!;
  const input = { ...safra, commercialQuote, salePrice: 399000.10, downPayment: 0, balloonTotal: 399000.10 };
  const rows = buildProposalPlan(input);
  assert.deepEqual(rows.map(row => row.amount), [99750.03, 99750.02, 99750.03, 99750.02]);
  assert.equal(sum(rows), 399000.10);
  assert.deepEqual(buildProposalPlan({ ...input, commercialQuote: undefined }).map(row => row.amount), [99750.03, 99750.02, 99750.02, 99750.03]);
  const flexQuote = quoteProposalPlan({ baseAmount: 999999, commercialPlan: "flex", policy: policyV2 })!;
  const flex = buildProposalPlan({ ...investor, commercialPlan: "flex", commercialQuote: flexQuote,
    salePrice: flexQuote.net_amount, downPayment: 399000.35, downCount: 6, monthlyRate: 0,
    balloonTotal: 399000.10, balloonCount: 4, balloonFrequency: 12 });
  assert.deepEqual(flex.filter(row => row.installment_type === "entrada").map(row => row.amount), [66500.06, 66500.06, 66500.06, 66500.05, 66500.06, 66500.06]);
  assert.deepEqual(flex.filter(row => row.installment_type === "balao").map(row => row.principal_amount), [99750.03, 99750.02, 99750.03, 99750.02]);
  const workQuote = quoteProposalPlan({ baseAmount: 1995000.20, commercialPlan: "investidor", constructionCount: 24, policy: policyV2 })!;
  const works = buildProposalPlan({ ...investor, commercialQuote: workQuote, salePrice: workQuote.net_amount,
    downPayment: proposalPercentageAmount(workQuote.base_amount, 10), constructionTotal: workQuote.construction_net_amount })
    .filter(row => row.phase === "obras");
  assert.equal(sum(works), 399000.04);
  assert.equal(works[8].amount, 16625.01);
  assert.equal(works[9].amount, 16625);
});

test("invalid configuration and mismatched quotes never silently apply a new commercial calculation", () => {
  assert.equal(quoteProposalPlan({ baseAmount: NaN, commercialPlan: "a_vista", policy: policyV2 }), undefined);
  assert.equal(quoteProposalPlan({ baseAmount: 396000, commercialPlan: "investidor", constructionCount: 25, policy: policyV2 }), undefined);
  const unknownVersion = { ...policyV2, parameters: { ...policyV2.parameters, proposal_calculation_version: 3 } };
  assert.equal(quoteProposalPlan({ baseAmount: 396000, commercialPlan: "flex", policy: unknownVersion }), undefined);
  const invalidConfig = { ...policyV2, parameters: { ...policyV2.parameters, proposal_plans: { a_vista: { enabled: true, discount_pct: NaN } } } };
  assert.equal(quoteProposalPlan({ baseAmount: 396000, commercialPlan: "a_vista", policy: invalidConfig }), undefined);
  assert.equal(getProposalPlanPolicy(invalidConfig, "a_vista"), undefined);
  assert.equal(getProposalPlanPolicy(unknownVersion, "flex"), undefined);
  const incompleteV2 = { ...policy, parameters: { ...policy.parameters, proposal_calculation_version: 2 } };
  for (const code of ["flex", "safra", "investidor"] as const) assert.equal(getProposalPlanPolicy(incompleteV2, code), undefined);
  const commercialQuote = quoteProposalPlan({ baseAmount: 396000, commercialPlan: "flex", policy: policyV2 })!;
  assert.deepEqual(buildProposalPlan({ ...investor, commercialQuote }), []);
  assert.deepEqual(buildProposalPlan({ ...investor, commercialPlan: "flex", commercialQuote: { ...commercialQuote, net_amount: 395999 } }), []);
});
