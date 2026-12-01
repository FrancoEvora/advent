// Exercise the actual component's event handlers with synthetic hook state.
// No browser, authentication, reservation, external message or network request.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire, Module } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript"), React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (name, ...args) { return originalResolve.call(this, name.startsWith("@/") ? path.resolve("src", name.slice(2)) : name, ...args); };
const compile = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText, filename);
require.extensions[".ts"] = compile;
require.extensions[".tsx"] = compile;
require.extensions[".css"] = module => { module.exports = new Proxy({}, { get: (_, key) => String(key) }); };
const { ProposalSimulator } = require("../src/components/erp/broker/proposal-simulator.tsx");

const configuration = {
  flex: { enabled: true }, safra: { enabled: true },
  investidor: { enabled: true, down_payment_pct: 0.1, max_down_payment_installments: 6,
    construction_pct: 0.2, max_construction_installments: 24, allowed_terms: [120, 180],
    interest_rate_tiers: [{ max_installments: 120, monthly_interest_rate: 0.005 }, { max_installments: 180, monthly_interest_rate: 0.0075 }],
    construction_balloon_count: 4, construction_balloon_amount: 9600, construction_balloon_frequency_months: 6 },
};
const fixture = () => ({
  units: [{ id: "unit", project_id: "project", unit_code: "TEST-A01", area: 360, list_price: 396000, price_per_sqm: 1100 }],
  crm: { records: [{ id: "lead", project_id: "project", person_name: "Cliente sintético", record_status: "aberta" }] },
  data: { projects: [{ id: "project", name: "Projeto sintético" }] },
  commerce: { lead_policies: [], policies: [{ id: "policy", project_id: "project", is_default: true,
    name: "Política sintética", min_down_payment_pct: 0, max_installments: 180, monthly_interest_rate: 0.0033,
    max_down_payment_installments: 6, down_payment_frequency_days: 30, down_payment_interest_rate: 0.0033,
    balloon_limit_pct: 0.4, balloon_frequency_months: 12, grace_months: 0, indexer: "IPCA", reservation_validity_hours: 24,
    parameters: { annual_balloon_max_count: 8, proposal_plans: structuredClone(configuration) } }] },
});

function* walk(node) {
  if (Array.isArray(node)) { for (const child of node) yield* walk(child); return; }
  if (!React.isValidElement(node)) return;
  yield node;
  yield* walk(node.props.children);
}
const text = node => Array.isArray(node) ? node.map(text).join("") : React.isValidElement(node) ? text(node.props.children) : node == null || typeof node === "boolean" ? "" : String(node);
function harness(loaded = fixture()) {
  const values = [], refs = [];
  let tree;
  const render = () => {
    const oldState = React.useState, oldRef = React.useRef;
    let stateIndex = 0, refIndex = 0;
    React.useState = initial => {
      const index = stateIndex++;
      if (!(index in values)) values[index] = typeof initial === "function" ? initial() : initial;
      return [values[index], value => { values[index] = typeof value === "function" ? value(values[index]) : value; }];
    };
    React.useRef = initial => refs[refIndex++] ??= { current: initial };
    try { tree = ProposalSimulator({ loaded, initialLeadId: "lead", initialUnitId: "unit", close() {}, async done() {} }); }
    finally { React.useState = oldState; React.useRef = oldRef; }
    refs[0].current = { reportValidity: () => true };
    return tree;
  };
  const find = predicate => {
    const found = [...walk(tree)].find(predicate);
    assert.ok(found, "Expected a matching element in the actual proposal component");
    return found;
  };
  const field = (label, type) => {
    const element = find(node => node.type === "label" && text(node).startsWith(label));
    const control = [...walk(element.props.children)].find(node => node.type === type);
    assert.ok(control, `Missing ${type} for ${label}`);
    return control;
  };
  render();
  return {
    render, find, field,
    plan(code) { find(node => node.type === "input" && node.props.name === "commercial_plan" && node.props.value === code).props.onChange(); render(); },
    change(label, type, value) { field(label, type).props.onChange({ target: { value: String(value) } }); render(); },
    toggle() { const checkbox = find(node => node.type === "input" && node.props.type === "checkbox"); checkbox.props.onChange({ target: { checked: !checkbox.props.checked } }); render(); },
    price(value) { find(node => typeof node.type === "function" && node.type.name === "CurrencyInput").props.onValueChange(value); render(); },
    document() { return find(node => typeof node.type === "function" && node.type.name === "BrokerPdfActions").props.getDocument(); },
    html() { return renderToStaticMarkup(tree); },
  };
}

const view = harness();
view.find(node => node.type === "textarea" && node.props.name === "conditions_text").props.onChange({ target: { value: "Observação preservada" } });
view.render();
view.plan("investidor");
assert.equal(view.field("Lote disponível", "select").props.value, "unit");
assert.equal(view.find(node => typeof node.type === "function" && node.type.name === "BrokerLeadSelect").props.value, "lead");
assert.equal(view.field("Parcelas da entrada", "select").props.value, 6);
assert.deepEqual([...walk(view.field("Parcelas do saldo", "select").props.children)].map(node => node.props.value), [120, 180]);
assert.equal(view.field("Entrada (%)", "input").props.readOnly, true);
assert.ok(!view.html().includes('value="sacoc"'));
assert.equal(view.document().conditions_text, "Observação preservada");
assert.equal(view.document().commercial_plan, "investidor");
assert.equal(view.document().monthly_interest_rate, 0.0075);
assert.equal(view.document().payment_plan.find(row => row.phase === "saldo").amount, 2811.55);
view.change("Parcelas do saldo", "select", 120);
assert.equal(view.document().monthly_interest_rate, 0.005);
view.change("Parcelas do saldo", "select", 180);

view.price(495000);
assert.equal(view.document().down_payment, 49500);
assert.equal(view.document().plan_terms.construction_total, 99000);
const balanceBeforeBalloons = view.document().payment_plan.filter(row => row.phase === "saldo");
view.toggle();
assert.equal(view.document().balloon_total, 38400);
assert.equal(view.document().payment_plan.find(row => row.installment_type === "reforco").amount, 2525);
assert.deepEqual(view.document().payment_plan.filter(row => row.phase === "saldo"), balanceBeforeBalloons);
view.change("Parcelas durante as obras", "select", 12);
assert.equal(view.document().balloon_total, 0);
assert.equal(view.document().payment_plan.find(row => row.installment_type === "reforco").amount, 8250);
assert.equal(view.find(node => node.type === "input" && node.props.type === "checkbox").props.disabled, true);
view.plan("flex");
assert.equal(view.document().sale_price, 495000);
assert.equal(view.document().customer_name, "Cliente sintético");
assert.equal(view.document().conditions_text, "Observação preservada");
assert.ok(view.html().includes('value="sacoc"'));
assert.equal(view.field("Entrada (%)", "input").props.value, 0);
view.find(node => node.type === "input" && node.props.name === "amortization_method" && node.props.value === "sacoc").props.onChange();
view.render();
assert.equal(view.document().amortization_method, "sacoc");
console.log("Plan handlers preserve buyer, lot, proposed price and notes; Investor rates and work balloons are consistent");

view.plan("safra");
assert.ok(!view.html().includes('value="sacoc"'), "Safra must not offer SACOC");
assert.equal(view.document().amortization_method, "price", "Switching from Flex SACOC to Safra must reset to Price");
assert.ok(!view.html().includes('aria-label="Sistema de amortização"'));
assert.ok(!view.html().includes("Parcelas mensais"));
assert.ok(!view.html().includes("Parcelas da entrada"));
assert.deepEqual([...walk(view.field("Quantidade de balões", "select").props.children)].map(node => node.props.value), [1, 2, 3, 4]);
assert.equal(view.field("Quantidade de balões", "select").props.value, 4);
assert.equal(view.document().monthly_interest_rate, 0);
assert.equal(view.document().balloon_total, 495000);
assert.equal(view.document().plan_terms.first_due, null);
assert.equal(view.document().payment_plan.length, 4, "Zero entry must generate only four annual payments");
assert.ok(view.document().payment_plan.every(row => row.installment_type === "balao"));
view.change("Entrada (%)", "input", 10);
assert.equal(view.document().payment_plan.length, 5);
assert.equal(view.document().payment_plan.filter(row => row.installment_type === "entrada").length, 1);
view.change("Quantidade de balões", "select", 3);
view.price(400000.01);
assert.equal(view.document().down_payment, 40000);
assert.equal(view.document().balloon_total, 360000.01);
assert.equal(view.document().payment_plan.filter(row => row.installment_type === "balao").length, 3);
assert.equal(Number(view.document().payment_plan.reduce((total, row) => total + row.amount, 0).toFixed(2)), 400000.01);
assert.ok(view.document().payment_plan.every(row => row.installment_type !== "mensal"));
view.change("Entrada (%)", "input", 100);
assert.equal(view.field("Quantidade de balões", "select").props.disabled, true);
assert.equal(view.field("Primeiro vencimento da safra", "input").props.disabled, true);
assert.equal(view.document().balloon_total, 0);
assert.equal(view.document().payment_plan.length, 1);
console.log("Safra offers only entry at sight and up to four annual payments, covering the entire price without interest or monthly installments");

const graceFixture = fixture();
graceFixture.commerce.policies[0].grace_months = 1;
const graceView = harness(graceFixture);
graceView.plan("safra");
const year = Math.max(2031, new Date().getUTCFullYear() + 2);
graceView.change("Entrada (%)", "input", 10);
graceView.change("Primeiro vencimento da entrada", "input", `${year}-03-31`);
assert.equal(graceView.field("Primeiro vencimento da safra", "input").props.min, `${year}-04-30`);
assert.equal(graceView.field("Primeiro vencimento da safra", "input").props.value, `${year + 1}-03-31`, "Annual default preserves the entry day without monthly clamping");
graceView.change("Primeiro vencimento da safra", "input", `${year}-06-30`);
assert.deepEqual(graceView.document().payment_plan.filter(row => row.installment_type === "balao").map(row => row.due_date), [0, 1, 2, 3].map(offset => `${year + offset}-06-30`));
graceView.change("Primeiro vencimento da safra", "input", `${year}-04-29`);
assert.throws(() => graceView.document(), /Revise/);
assert.equal(graceView.find(node => node.type === "button" && node.props.className === "primary").props.disabled, true);
graceView.change("Primeiro vencimento da safra", "input", `${year}-04-30`);
assert.equal(graceView.document().payment_plan.length, 5);
graceView.plan("flex");
assert.doesNotThrow(() => graceView.change("Parcelas mensais", "input", 999999999), "Intermediate out-of-range term must not crash the simulator");
assert.equal(graceView.find(node => node.type === "button" && node.props.className === "primary").props.disabled, true);
console.log("Safra ignores monthly grace, preserves annual dates and blocks premature balloons; Flex input handling remains intact");

const legacyFixture = fixture();
delete legacyFixture.commerce.policies[0].parameters.proposal_plans;
const legacyView = harness(legacyFixture);
for (const code of ["safra", "investidor"]) assert.equal(legacyView.find(node => node.type === "input" && node.props.name === "commercial_plan" && node.props.value === code).props.disabled, true);
assert.equal(legacyView.document().commercial_plan, "flex");
console.log("Unconfigured variants remain disabled while existing Flex policies work");

const v2Fixture = fixture();
const v2Policy = v2Fixture.commerce.policies[0];
v2Policy.max_installments = 240;
Object.assign(v2Policy.parameters, {
  proposal_calculation_version: 2,
  interest_rate_tiers: [
    { max_installments: 96, monthly_interest_rate: 0.0033 },
    { max_installments: 120, monthly_interest_rate: 0.005 },
    { max_installments: 180, monthly_interest_rate: 0.006 },
    { max_installments: 240, monthly_interest_rate: 0.0085 },
  ],
  down_payment_options: [{ installments: 3, monthly_interest_rate: 0 }, { installments: 6, monthly_interest_rate: 0.0033 }],
});
Object.assign(v2Policy.parameters.proposal_plans.flex, { balloon_interest_mode: "compound_monthly" });
Object.assign(v2Policy.parameters.proposal_plans.safra, { max_balloon_count: 4, max_discount_pct: 0.1 });
Object.assign(v2Policy.parameters.proposal_plans.investidor, {
  construction_discount_max_pct: 0.1, allowed_terms: [120, 180, 240],
  interest_rate_tiers: [{ max_installments: 120, monthly_interest_rate: 0.005 }, { max_installments: 180, monthly_interest_rate: 0.0075 }, { max_installments: 240, monthly_interest_rate: 0.0085 }],
});
v2Policy.parameters.proposal_plans.a_vista = { enabled: true, discount_pct: 0.18 };
const currentView = harness(v2Fixture);
currentView.price(400000);
currentView.plan("a_vista");
assert.equal(currentView.document().sale_price, 328000);
assert.equal(currentView.document().plan_terms.pricing.discount_amount, 72000);
assert.equal(currentView.document().indexer, null);
assert.equal(currentView.document().payment_plan.length, 1);
assert.equal(currentView.document().payment_plan[0].amount, 328000);
assert.ok(!currentView.html().includes('aria-label="Sistema de amortização"'));
assert.ok(!currentView.html().includes("0 mensais"));
assert.ok(!currentView.html().includes('data-testid="balloon-total"'));

currentView.plan("safra");
currentView.change("Entrada (%)", "input", 10);
for (const [count, net, discount] of [[1, 360000, 40000], [2, 373333.33, 26666.67], [3, 386666.67, 13333.33], [4, 400000, 0]]) {
  currentView.change("Quantidade de balões", "select", count);
  const doc = currentView.document();
  assert.equal(doc.sale_price, net);
  assert.equal(doc.plan_terms.pricing.discount_amount, discount);
  assert.equal(doc.down_payment, Math.round(net * 10) / 100);
  assert.equal(doc.payment_plan.filter(row => row.installment_type === "balao").length, count);
  assert.equal(Number(doc.payment_plan.reduce((sum, row) => sum + row.amount, 0).toFixed(2)), net);
}
currentView.change("Entrada (%)", "input", "");
assert.equal(currentView.field("Entrada (%)", "input").props.value, "", "Deleting zero must leave the field empty");
assert.throws(() => currentView.document(), /Revise/);
assert.equal(currentView.find(node => node.type === "button" && node.props.className === "primary").props.disabled, true);
currentView.change("Entrada (%)", "input", "12.5");
assert.equal(currentView.document().down_payment, 50000);
currentView.change("Entrada (%)", "input", 100);
assert.throws(() => currentView.document(), /Revise/);
assert.ok(currentView.html().includes("selecione Pagamento à vista"));

currentView.plan("investidor");
assert.deepEqual([...walk(currentView.field("Parcelas do saldo", "select").props.children)].map(node => node.props.value), [120, 180, 240]);
assert.equal(currentView.document().monthly_interest_rate, 0.0085);
currentView.change("Parcelas durante as obras", "select", 1);
const constructionDoc = currentView.document();
assert.equal(constructionDoc.plan_terms.pricing.base_amount, 400000);
assert.equal(constructionDoc.sale_price, 392000);
assert.equal(constructionDoc.down_payment, 40000);
assert.equal(constructionDoc.plan_terms.construction_total, 72000);
assert.equal(constructionDoc.plan_terms.pricing.construction_discount_amount, 8000);
assert.equal(constructionDoc.payment_plan.find(row => row.installment_type === "mensal").amount, 2739.27);
assert.ok(!currentView.html().includes('value="sacoc"'));
currentView.change("Parcelas durante as obras", "select", 24);
assert.equal(currentView.document().sale_price, 400000);
assert.equal(currentView.document().plan_terms.construction_total, 80000);

currentView.plan("flex");
assert.equal(currentView.document().monthly_interest_rate, 0.0085);
assert.equal(currentView.document().payment_plan.filter(row => row.installment_type === "mensal").length, 240);
currentView.change("Entrada (%)", "input", "");
assert.equal(currentView.field("Entrada (%)", "input").props.value, "");
assert.throws(() => currentView.document(), /Revise/);
currentView.change("Entrada (%)", "input", "0");
assert.equal(currentView.document().down_payment, 0);
currentView.toggle();
currentView.change("Percentual total em balões (%)", "input", "");
assert.equal(currentView.field("Percentual total em balões (%)", "input").props.value, "");
assert.throws(() => currentView.document(), /Revise/);
assert.equal(currentView.find(node => node.type === "button" && node.props.className === "primary").props.disabled, true);
currentView.change("Percentual total em balões (%)", "input", "20");
const flexDoc = currentView.document();
assert.equal(flexDoc.balloon_total, 80000);
const flexBalloons = flexDoc.payment_plan.filter(row => row.installment_type === "balao");
assert.equal(flexBalloons[0].principal_amount, 20000);
assert.equal(flexBalloons[0].amount, 22138.12);
assert.equal(flexBalloons[0].interest_amount, 2138.12);
assert.ok(flexBalloons.at(-1).amount > flexBalloons[0].amount);
assert.equal(flexBalloons.reduce((sum, row) => sum + row.principal_amount, 0), flexDoc.balloon_total);
assert.ok(currentView.html().includes("Juros dos balões"));
assert.ok(!currentView.html().includes("Balões nominais"));
assert.equal(flexDoc.plan_terms.pricing.discount_amount, 0);
console.log("V2 UI applies cash/Safra/works discounts once, preserves base allocations, offers 240 months and compounds Flex balloons; cleared percentages stay editable and cannot submit until valid");

const reducedSafraFixture = structuredClone(v2Fixture);
reducedSafraFixture.commerce.policies[0].parameters.proposal_plans.safra.max_balloon_count = 2;
const reducedSafraView = harness(reducedSafraFixture);
reducedSafraView.plan("safra");
assert.equal(reducedSafraView.field("Quantidade de balões", "select").props.value, 2);
assert.deepEqual([...walk(reducedSafraView.field("Quantidade de balões", "select").props.children)].map(node => node.props.value), [1, 2]);
assert.equal(reducedSafraView.document().plan_terms.pricing.discount_amount, 0);
reducedSafraView.change("Quantidade de balões", "select", 1);
assert.equal(reducedSafraView.document().plan_terms.pricing.discount_rate, 0.1);
console.log("Safra respects a lower annual-balloon cap saved in the policy editor");

currentView.price(400000.35);
currentView.plan("investidor");
assert.equal(currentView.document().down_payment, 40000.04, "Entry percentages must match the server's decimal rounding");
currentView.price(399000.10);
currentView.plan("safra");
assert.deepEqual(currentView.document().payment_plan.filter(row => row.installment_type === "balao").map(row => row.amount), [99750.03, 99750.02, 99750.03, 99750.02]);
console.log("V2 percentages and per-row annual allocations preserve the server's exact cent values");

// Investor snapshots expose the server's canonical post-construction principal
// separately from the work stage, including its nominal balloons.
const originalLoad = Module._load, originalState = React.useState;
Module._load = function (name, ...args) { return name === "next/navigation" ? { useParams: () => ({ token: "synthetic-only" }) } : originalLoad.call(this, name, ...args); };
const PublicProposal = require("../src/app/proposta/[token]/page.tsx").default;
const snapshot = {
  proposal: { number: "TEST-INV", customer_name: "Cliente sintético", commercial_plan: "investidor",
    plan_terms: { construction_total: 79200 }, sale_price: 396000, list_price: 396000, down_payment: 39600,
    discount_amount: 0, financed_amount: 277200, installments_count: 180, monthly_interest_rate: 0.0075, indexer: "IPCA" },
  unit: { code: "TEST-A01", block: "A", lot: "01", area: 360 }, project: { name: "Projeto sintético" }, installments: [],
};
let publicStateIndex = 0;
React.useState = initial => originalState(publicStateIndex++ === 0 ? snapshot : initial);
try {
  const html = renderToStaticMarkup(React.createElement(PublicProposal)).replaceAll("\u00a0", " ");
  assert.match(html, /Saldo financiado<\/small><strong>R\$ 277\.200,00/);
  assert.match(html, /Durante as obras<\/small><strong>R\$ 79\.200,00/);
  console.log("Saved Investor customer view separates works from the post-construction financed balance");

  const annualSnapshot = { ...snapshot, proposal: { ...snapshot.proposal,
    commercial_plan: "safra", plan_terms: { balloon_count: 4, first_due: null },
    installments_count: 0, monthly_interest_rate: 0, balloon_total: 356400, financed_amount: 356400,
  }, installments: [
    { number: 1, type: "entrada", due_date: "2031-03-31", amount: 39600 },
    ...[0, 1, 2, 3].map(offset => ({ number: offset + 2, type: "balao", due_date: `${2032 + offset}-03-31`, amount: 89100 })),
  ] };
  publicStateIndex = 0;
  React.useState = initial => originalState(publicStateIndex++ === 0 ? annualSnapshot : initial);
  const annualHtml = renderToStaticMarkup(React.createElement(PublicProposal));
  for (const label of ["Plano Safra", "4 balões anuais", "Saldo em balões", "Sem juros", "sem parcelas mensais", "IPCA"]) assert.ok(annualHtml.includes(label), label);
  for (const label of ["0 meses", "Juros mensais", "Sistema: Price"]) assert.ok(!annualHtml.includes(label), label);

  const PublicContract = require("../src/app/contrato/[token]/page.tsx").default;
  const contractSnapshot = { ...snapshot, contract: { number: "TEST-CONTRACT" },
    template: { title: "Texto contratual original", body: "Corpo original preservado.", clauses: [{ title: "Cláusula original", text: "Conteúdo original preservado." }] },
    installments: [
      { number: 1, type: "reforco", due_date: "2031-01-31", amount: 3300 },
      { number: 2, type: "mensal", due_date: "2033-01-31", amount: 2811.55 },
      { number: 3, type: "balao", due_date: "2031-06-30", amount: 9600 },
    ] };
  publicStateIndex = 0;
  React.useState = initial => originalState(publicStateIndex++ === 0 ? contractSnapshot : initial);
  const contractHtml = renderToStaticMarkup(React.createElement(PublicContract));
  for (const label of ["Plano Investidor/Construtor", "Obras", "Saldo mensal", "Balão de obras", "Prazo do saldo", "Atualização do saldo", "Corpo original preservado.", "Conteúdo original preservado."]) assert.ok(contractHtml.includes(label), label);
  const annualContract = { ...contractSnapshot, proposal: annualSnapshot.proposal, installments: annualSnapshot.installments };
  publicStateIndex = 0;
  React.useState = initial => originalState(publicStateIndex++ === 0 ? annualContract : initial);
  const annualContractHtml = renderToStaticMarkup(React.createElement(PublicContract));
  for (const label of ["Plano Safra", "4 balões anuais", "Sem juros", "Correção monetária", "Corpo original preservado."]) assert.ok(annualContractHtml.includes(label), label);
  assert.ok(!annualContractHtml.includes("Prazo mensal"));
  assert.ok(!annualContractHtml.includes("0 meses"));
  console.log("Saved Safra proposals and contracts show annual balloons, zero interest and monetary correction without a monthly financing stage");
  const legacyContractSnapshot = structuredClone(contractSnapshot);
  delete legacyContractSnapshot.proposal.commercial_plan;
  delete legacyContractSnapshot.proposal.plan_terms;
  publicStateIndex = 0;
  React.useState = initial => originalState(publicStateIndex++ === 0 ? legacyContractSnapshot : initial);
  const legacyContractHtml = renderToStaticMarkup(React.createElement(PublicContract));
  assert.ok(legacyContractHtml.includes("Plano Flex"));
  assert.ok(legacyContractHtml.includes("Reforço"));
  assert.ok(!legacyContractHtml.includes("Balão de obras"));
  console.log("Contract snapshots render modality and stage labels with Flex fallback; original clauses remain present");
} finally { React.useState = originalState; Module._load = originalLoad; }

const entryFixture = structuredClone(v2Fixture);
const entryPolicy = entryFixture.commerce.policies[0];
entryPolicy.monthly_interest_rate = .006;
entryPolicy.down_payment_interest_rate = 0;
entryPolicy.parameters.down_payment_options = [{ installments: 6, monthly_interest_rate: 0 }];
entryPolicy.parameters.interest_rate_tiers.forEach(tier => tier.monthly_interest_rate = .006);
for (const code of ['flex', 'investidor']) Object.assign(entryPolicy.parameters.proposal_plans[code], { entry_discount_max_pct: .1, entry_discount_max_installments: 6 });
entryPolicy.parameters.proposal_plans.investidor.interest_rate_tiers.forEach(tier => tier.monthly_interest_rate = .006);
for (const code of ['flex', 'investidor']) {
  const entryView = harness(entryFixture);
  entryView.price(400000); entryView.plan(code);
  if (code === 'flex') entryView.change('Entrada (%)', 'input', 10);
  for (let count = 1; count <= 6; count++) {
    entryView.change('Parcelas da entrada', 'select', count);
    const doc = entryView.document(), pricing = doc.plan_terms.pricing;
    assert.equal(pricing.entry_discount_amount, [4000, 3200, 2400, 1600, 800, 0][count - 1]);
    assert.equal(doc.down_payment, 40000 - pricing.entry_discount_amount);
    assert.equal(doc.sale_price, 400000 - pricing.entry_discount_amount);
    assert.equal(Number(doc.payment_plan.filter(row => row.installment_type === 'entrada').reduce((s, r) => s + r.amount, 0).toFixed(2)), doc.down_payment);
    assert.ok(entryView.html().includes('data-testid="entry-discount"'));
    assert.ok(entryView.html().includes('Entrada a pagar'));
    assert.equal(doc.monthly_interest_rate, .006);
  }
  entryView.change('Parcelas da entrada', 'select', 1);
  if (code === 'investidor') {
    entryView.change('Parcelas durante as obras', 'select', 1);
    assert.equal(entryView.document().sale_price, 388000);
    assert.equal(entryView.document().plan_terms.pricing.discount_amount, 12000);
  } else {
    entryView.toggle();
    entryView.change('Percentual total em balões (%)', 'input', 20);
    const balloonPrincipal = entryView.document().balloon_total;
    entryView.change('Parcelas da entrada', 'select', 6);
    assert.equal(entryView.document().balloon_total, balloonPrincipal, 'Entry discount must not shift principal between monthly and balloon tranches');
  }
}
console.log('Entry UI: 10/8/6/4/2/0% discounts, actual net entry, separate works discount, preserved financed principal and 0.60% monthly rates.');

const parallelFixture = structuredClone(entryFixture);
parallelFixture.commerce.policies[0].parameters.proposal_plans.flex.financing_start_rule = 'proposal_plus_30_days';
const parallelView = harness(parallelFixture);
parallelView.price(400000);
parallelView.change('Entrada (%)', 'input', 10);
let commonFirstDue;
for (let count = 1; count <= 6; count++) {
  parallelView.change('Parcelas da entrada', 'select', count);
  const doc = parallelView.document();
  assert.equal(doc.plan_terms.financing_start_rule, 'proposal_plus_30_days');
  assert.equal((Date.parse(doc.plan_terms.first_due) - Date.parse(doc.plan_terms.schedule_reference_date)) / 86400000, 30);
  commonFirstDue ??= doc.plan_terms.first_due;
  assert.equal(doc.plan_terms.first_due, commonFirstDue);
  assert.equal(doc.payment_plan.find(row => row.installment_type === 'mensal').due_date, commonFirstDue);
  assert.equal(parallelView.field('Primeiro vencimento mensal', 'input').props.readOnly, true);
  assert.ok(parallelView.html().includes('Conferir o total a pagar em cada mês'));
  if (count > 1) {
    assert.equal(doc.payment_plan.find(row => row.installment_type === 'entrada').due_date, commonFirstDue);
    assert.ok(parallelView.html().includes('data-testid="flex-overlap"'));
  }
}
parallelView.change('Primeiro vencimento mensal', 'input', '2099-01-01');
assert.equal(parallelView.document().plan_terms.first_due, commonFirstDue);
parallelView.change('Entrada (%)', 'input', 0);
assert.equal(parallelView.document().payment_plan.filter(row => row.installment_type === 'entrada').length, 0);
assert.ok(!parallelView.html().includes('data-testid="flex-overlap"'));
parallelView.plan('investidor');
assert.equal(parallelView.document().plan_terms.financing_start_rule, undefined);
assert.ok(parallelView.document().plan_terms.first_due > commonFirstDue);
parallelView.plan('safra');
assert.equal(parallelView.document().plan_terms.first_due, null);
assert.equal(parallelView.document().plan_terms.financing_start_rule, undefined);
console.log('Flex starts in 30 days for all six entry counts, locks its monthly date, displays overlap totals and preserves Constructor/Safra.');

// Restoring the sequential policy must change the already-deployed simulator
// without altering discounts or allowing an overlap through the date field.
const afterEntryFixture = structuredClone(parallelFixture);
delete afterEntryFixture.commerce.policies[0].parameters.proposal_plans.flex.financing_start_rule;
const afterEntryView = harness(afterEntryFixture);
afterEntryView.price(400000);
afterEntryView.change('Entrada (%)', 'input', 10);
for (let count = 1; count <= 6; count++) {
  afterEntryView.change('Parcelas da entrada', 'select', count);
  afterEntryView.change('Primeiro vencimento da entrada', 'input', '2096-01-31');
  const doc = afterEntryView.document();
  const lastEntry = doc.payment_plan.filter(row => row.installment_type === 'entrada').at(-1).due_date;
  const firstMonthly = doc.payment_plan.find(row => row.installment_type === 'mensal').due_date;
  assert.equal(firstMonthly, require('../src/lib/broker-payment-plan.ts').calendarMonth(lastEntry, 1));
  assert.equal(afterEntryView.field('Primeiro vencimento mensal', 'input').props.min, firstMonthly);
  assert.equal(doc.plan_terms.financing_start_rule, undefined);
  assert.equal(doc.plan_terms.pricing.entry_discount_amount, [4000, 3200, 2400, 1600, 800, 0][count - 1]);
  assert.equal(doc.monthly_interest_rate, .006);
  assert.ok(afterEntryView.html().includes('As mensais começam no mês seguinte à última entrada.'));
  assert.ok(!afterEntryView.html().includes('Entrada parcelada e mensais são pagas em paralelo'));
  assert.ok(!afterEntryView.html().includes('data-testid="flex-overlap"'));
}
console.log('Restored Flex: all six entry terms finish before monthly financing begins, with original interest and entry discounts.');

const sequentialFixture = structuredClone(afterEntryFixture);
sequentialFixture.commerce.policies[0].parameters.proposal_plans.investidor.construction_start_rule = 'after_entry';
const sequentialView = harness(sequentialFixture);
sequentialView.price(400000); sequentialView.plan('investidor');
for (let count = 1; count <= 6; count++) {
  sequentialView.change('Parcelas da entrada', 'select', count);
  sequentialView.change('Primeiro vencimento da entrada', 'input', '2096-01-31');
  for (const works of [1, 12, 24]) {
    sequentialView.change('Parcelas durante as obras', 'select', works);
    const doc = sequentialView.document();
    const lastEntry = doc.payment_plan.filter(row => row.installment_type === 'entrada').at(-1).due_date;
    const workRows = doc.payment_plan.filter(row => row.installment_type === 'reforco');
    const addMonth = require('../src/lib/broker-payment-plan.ts').calendarMonth;
    assert.equal(workRows[0].due_date, addMonth(lastEntry, 1));
    assert.equal(doc.payment_plan.find(row => row.installment_type === 'mensal').due_date, addMonth(workRows.at(-1).due_date, 1));
    assert.equal(sequentialView.field('Primeiro vencimento das obras', 'input').props.min, workRows[0].due_date);
    assert.equal(doc.plan_terms.construction_start_rule, 'after_entry');
    assert.equal(doc.plan_terms.pricing.entry_discount_amount, [4000, 3200, 2400, 1600, 800, 0][count - 1]);
    assert.ok(sequentialView.html().includes('Etapas em sequência: primeiro a entrada'));
    assert.ok(!sequentialView.html().includes('Entrada e obras podem ter vencimentos no mesmo período'));
  }
}
sequentialView.toggle();
const sequentialDoc = sequentialView.document();
assert.ok(sequentialDoc.payment_plan.filter(row => row.installment_type === 'balao').every(row => row.due_date > sequentialDoc.payment_plan.filter(row => row.installment_type === 'entrada').at(-1).due_date));
sequentialView.change('Primeiro vencimento das obras', 'input', sequentialDoc.payment_plan.filter(row => row.installment_type === 'entrada').at(-1).due_date);
assert.throws(() => sequentialView.document(), /Revise os valores, as datas/);
console.log('Constructor: entry, works and financed balance follow sequentially for all six entry counts; overlapping works are blocked and work balloons follow their stage.');
