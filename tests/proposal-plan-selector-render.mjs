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
view.change("Parcelas mensais", "input", 6);
const seasonalDate = view.field("Primeiro vencimento da safra", "input");
view.change("Primeiro vencimento da safra", "input", seasonalDate.props.min);
assert.equal(view.field("Quantidade de balões", "select").props.value, 1);
assert.equal(view.document().payment_plan.filter(row => row.installment_type === "balao").length, 1);
assert.equal(view.document().payment_plan.find(row => row.installment_type === "balao").due_date, seasonalDate.props.min);
view.toggle();
assert.equal(view.field("Primeiro vencimento da safra", "input").props.disabled, true);
assert.equal(view.document().balloon_total, 0);
assert.equal(view.document().payment_plan.filter(row => row.installment_type === "balao").length, 0);
console.log("Safra accepts an early seasonal payment inside a short term and can disable seasonal payments");

const graceFixture = fixture();
graceFixture.commerce.policies[0].grace_months = 1;
const graceView = harness(graceFixture);
graceView.plan("safra");
const year = Math.max(2031, new Date().getUTCFullYear() + 2);
graceView.change("Primeiro vencimento da entrada", "input", `${year - 1}-12-31`);
graceView.change("Primeiro vencimento mensal", "input", `${year}-01-31`);
graceView.change("Parcelas mensais", "input", 2);
assert.equal(graceView.field("Primeiro vencimento da safra", "input").props.max, `${year}-03-31`, "Safra limit keeps the original day across grace and month-end clamping");
graceView.change("Primeiro vencimento da safra", "input", `${year}-03-31`);
assert.equal(graceView.document().payment_plan.find(row => row.installment_type === "balao").due_date, `${year}-03-31`);
assert.doesNotThrow(() => graceView.change("Parcelas mensais", "input", 999999999), "Intermediate out-of-range term must not crash the simulator");
assert.equal(graceView.find(node => node.type === "button" && node.props.className === "primary").props.disabled, true);
console.log("Safra grace and month-end boundaries agree with the engine; invalid numeric input remains editable");

const legacyFixture = fixture();
delete legacyFixture.commerce.policies[0].parameters.proposal_plans;
const legacyView = harness(legacyFixture);
for (const code of ["safra", "investidor"]) assert.equal(legacyView.find(node => node.type === "input" && node.props.name === "commercial_plan" && node.props.value === code).props.disabled, true);
assert.equal(legacyView.document().commercial_plan, "flex");
console.log("Unconfigured variants remain disabled while existing Flex policies work");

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
