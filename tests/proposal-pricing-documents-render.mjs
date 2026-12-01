// Saved v2 pricing consumers, with synthetic data and intercepted persistence only.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire, Module } from "node:module";
import { pricingV2Policy, pricingV2Input } from "./fixtures/proposal-pricing-v2.mjs";
const require = createRequire(import.meta.url), ts = require("typescript"), React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const resolve = Module._resolveFilename, load = Module._load;
Module._resolveFilename = function (name, ...args) { return resolve.call(this, name.startsWith("@/") ? path.resolve("src", name.slice(2)) : name, ...args); };
const compile = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText, filename);
require.extensions[".ts"] = compile; require.extensions[".tsx"] = compile;
require.extensions[".css"] = module => { module.exports = { __esModule: true, default: {} }; };
const writes = [], client = { from(table) { return { upsert: async payload => { writes.push({ table, payload }); return { error: null }; } }; } };
Module._load = function (name, ...args) {
  if (name === "next/navigation") return { useParams: () => ({ token: "synthetic-only" }) };
  if (name === "@/lib/supabase") return { getSupabase: () => client };
  return load.call(this, name, ...args);
};
const PublicProposal = require("../src/app/proposta/[token]/page.tsx").default;
const PublicContract = require("../src/app/contrato/[token]/page.tsx").default;
const { ProposalsViewV56 } = require("../src/components/erp/crm-v5/sales/proposals-view-v56.tsx");
const { ContractsViewV65 } = require("../src/components/erp/crm-v5/sales/contracts-view-v65.tsx");
const { proposalSnapshot } = require("../src/components/erp/crm-v5/sales/utils.ts");
const { createContractShare } = require("../src/components/erp/crm-v5/sales/contract-share.ts");
const { quoteProposalPlan, buildProposalPlan } = require("../src/lib/proposal-plans.ts");
const { savedProposalPricing, savedBalloonCharges, proposalPaymentTermLabel } = require("../src/lib/proposal-payment-label.ts");
const project = { id: "project", name: "Projeto de teste", city: "Cidade", state: "MG" };
const unit = { id: "unit", unit_code: "TEST-A01", code: "TEST-A01", block_code: "A", block: "A", lot_number: "01", lot: "01", area: 300 };
const contract = { id: "contract", proposal_id: "proposal", unit_id: "unit", project_id: "project", contract_number: "TEST-C1", number: "TEST-C1", public_token: "contract-token", template_key: "base", status: "gerado" };
const data = { projects: [project], organization: { id: "org", name: "Empresa de teste" }, session: { user: { id: "user" } }, membership: { role: "admin" } };
const template = { template_key: "base", title: "Contrato de teste", body: "Condições acordadas.", clauses: [] };
function publicRender(Component, snapshot) {
  const originalState = React.useState; let index = 0;
  React.useState = initial => index++ === 0 ? [snapshot, () => {}] : originalState(initial);
  try { return renderToStaticMarkup(React.createElement(Component)); } finally { React.useState = originalState; }
}
function nodes(tree) { if (!tree || typeof tree !== "object") return []; if (Array.isArray(tree)) return tree.flatMap(nodes); return [tree, ...nodes(tree.props?.children)]; }
let printed = "";
global.location = { origin: "https://example.test" };
global.window = { open: () => ({ document: { write: value => { printed = value; }, close() {} } }) };
for (const code of ["a_vista", "safra", "investidor", "flex"]) {
  const quote = quoteProposalPlan({ baseAmount: 100000, commercialPlan: code, policy: pricingV2Policy, balloonCount: 2, constructionCount: 1 });
  const input = pricingV2Input(code, quote), plan = buildProposalPlan(input);
  const proposal = {
    id: "proposal", project_id: "project", unit_id: "unit", proposal_number: "TEST-1", number: "TEST-1", public_token: "proposal-token",
    customer_name: "Cliente de teste", customer_profile: {}, status: "aprovada", approval_status: "aprovada",
    commercial_plan: code, amortization_method: "price", list_price: 100000, discount_amount: quote.discount_amount,
    sale_price: quote.net_amount, down_payment: input.downPayment, down_payment_installments_count: 1,
    financed_amount: Math.round((quote.net_amount - input.downPayment - input.balloonTotal - (input.constructionTotal || 0)) * 100) / 100,
    installments_count: input.months, monthly_interest_rate: input.monthlyRate, indexer: code === "a_vista" ? null : "IPCA", balloon_total: input.balloonTotal,
    plan_terms: { pricing: quote, balloon_count: input.balloonCount, construction_count: input.constructionCount, construction_total: input.constructionTotal }, payment_plan: plan,
  };
  const installments = plan.map(row => ({ ...row, proposal_id: "proposal" }));
  const sales = { units: [unit], proposals: [proposal], contracts: [contract], installments, templates: [template], signatureEvents: [] };
  const snapshot = { ...proposalSnapshot(proposal, unit, project, data.organization, installments), contract, template };
  for (const Component of [PublicProposal, PublicContract]) {
    const html = publicRender(Component, snapshot);
    for (const label of ["Preço-base", "Valor líquido", "100.000,00"]) assert.ok(html.includes(label), `${code}: ${label}`);
    if (code === "a_vista") {
      for (const label of ["18.000,00", "82.000,00", "18%", "Pagamento único à vista", "Sem juros"]) assert.ok(html.includes(label), label);
      assert.ok(!/IPCA|Price|SACOC|0 meses|Prazo mensal|Juros mensais|Saldo financiado/.test(html));
    }
    if (code === "safra") {
      assert.ok(html.includes("6.666,67")); assert.ok(html.includes("93.333,33")); assert.ok(html.includes("2 balões anuais")); assert.ok(html.includes("IPCA"));
    }
    if (code === "investidor") {
      for (const label of ["2.000,00", "98.000,00", "20.000,00", "18.000,00", "240 meses", "somente à etapa de obras"]) assert.ok(html.includes(label), label);
    }
    if (code === "flex") {
      for (const label of ["Capital dos balões", "Juros dos balões", "Total dos balões com juros", "20.000,00", "Capital:", "Juros:", "240 meses", "0,85%", "IPCA"]) assert.ok(html.includes(label), label);
      assert.ok(!html.includes("Balões são nominais"));
    }
  }
  for (const [Component, label] of [[ProposalsViewV56, "Gerar PDF"], [ContractsViewV65, "Gerar contrato / PDF"]]) {
    const useState = React.useState, useEffect = React.useEffect;
    React.useState = initial => [typeof initial === "function" ? initial() : initial, () => {}]; React.useEffect = () => {};
    let tree; try { tree = Component({ data, sales, reload: async () => {} }); } finally { React.useState = useState; React.useEffect = useEffect; }
    nodes(tree).find(node => node.type === "button" && node.props.children === label).props.onClick();
    assert.ok(printed.includes("Preço-base")); assert.ok(printed.includes("Valor líquido"));
    if (code === "a_vista") assert.ok(!/IPCA|Price|SACOC|0 meses/.test(printed));
    if (code === "investidor") assert.ok(printed.includes("Obras antes do desconto"));
    if (code === "flex") assert.ok(printed.includes("Capital dos balões") && printed.includes("Juros dos balões"));
  }
  writes.length = 0; await createContractShare(data, sales, contract);
  assert.deepEqual(writes[0].payload.snapshot.proposal.plan_terms.pricing, quote);
  assert.equal(writes[0].payload.snapshot.proposal.list_price, 100000);
  assert.equal(writes[0].payload.snapshot.proposal.discount_amount, quote.discount_amount);
  if (code === "flex") {
    const balloon = plan.find(row => row.installment_type === "balao"), publicBalloon = snapshot.installments.find(row => row.number === balloon.installment_number);
    assert.equal(publicBalloon.principal_amount, balloon.principal_amount); assert.equal(publicBalloon.interest_amount, balloon.interest_amount);
    assert.deepEqual(writes[0].payload.snapshot.installments.find(row => row.number === balloon.installment_number), publicBalloon);
    assert.equal(savedBalloonCharges(proposal).principal, 20000);
  }
  assert.ok(savedProposalPricing(proposal));
  assert.equal(savedProposalPricing({ ...proposal, plan_terms: {} }), null, "No current discount is inferred for old proposals");
  assert.equal(savedProposalPricing({ ...proposal, plan_terms: { pricing: { ...quote, calculation_version: 1 } } }), null);
  if (code === "a_vista") assert.equal(proposalPaymentTermLabel(proposal), "Pagamento único à vista");
}
console.log("Pricing document consumers: saved discounts, cash without financing/indexer, 240 months, construction-only discount, balloon capital/interest, public snapshots and historical isolation passed");
