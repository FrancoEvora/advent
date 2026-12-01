// Synthetic commercial terms shared by consumer tests; never used as a production seed.
export const pricingV2Policy = {
  id: "policy", project_id: "project", name: "Política de teste", active: true, is_default: true,
  min_down_payment_pct: 0, max_installments: 240, monthly_interest_rate: .0085,
  indexer: "IPCA", grace_months: 0, balloon_frequency_months: 12, balloon_limit_pct: .4,
  allow_down_payment_installments: true, max_down_payment_installments: 6,
  down_payment_frequency_days: 30, down_payment_interest_rate: .0033,
  proposal_validity_days: 5, reservation_validity_hours: 24, max_discount_pct: .1, admin_approval_discount_pct: .05,
  parameters: {
    proposal_calculation_version: 2, annual_balloon_max_count: 4, retained_custom_field: "Preservar",
    interest_rate_tiers: [{ max_installments: 96, monthly_interest_rate: .0033 }, { max_installments: 120, monthly_interest_rate: .005 }, { max_installments: 180, monthly_interest_rate: .006 }, { max_installments: 240, monthly_interest_rate: .0085 }],
    proposal_plans: {
      flex: { enabled: true, balloon_interest_mode: "compound_monthly" },
      safra: { enabled: true, max_discount_pct: .1, max_balloon_count: 4 },
      a_vista: { enabled: true, discount_pct: .18 },
      investidor: {
        enabled: true, down_payment_pct: .1, max_down_payment_installments: 6,
        construction_pct: .2, max_construction_installments: 24, construction_discount_max_pct: .1,
        allowed_terms: [120, 180, 240],
        interest_rate_tiers: [{ max_installments: 120, monthly_interest_rate: .005 }, { max_installments: 180, monthly_interest_rate: .0075 }, { max_installments: 240, monthly_interest_rate: .0085 }],
        construction_balloon_count: 4, construction_balloon_amount: 9600, construction_balloon_frequency_months: 6,
      },
    },
  },
};

export function pricingV2Input(code, quote) {
  const cash = code === "a_vista", safra = code === "safra", investor = code === "investidor";
  return {
    commercialPlan: code, commercialQuote: quote, salePrice: quote.net_amount,
    downPayment: cash ? quote.net_amount : 10000, downCount: 1, downDue: "2027-01-31", downRate: 0,
    downFrequencyDays: 30, months: cash || safra ? 0 : 240, monthlyRate: cash || safra ? 0 : .0085,
    method: "price", firstDue: "2027-02-28", graceMonths: 0,
    balloonTotal: safra ? Math.round((quote.net_amount - 10000) * 100) / 100 : code === "flex" ? 20000 : 0,
    balloonCount: safra || code === "flex" ? 2 : 0, balloonFrequency: 12,
    ...(safra ? { firstBalloonDue: "2028-01-31" } : {}),
    ...(investor ? { constructionTotal: quote.construction_net_amount, constructionCount: 1, constructionFirstDue: "2027-01-31" } : {}),
  };
}
