import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire, Module } from "node:module";
import { pricingV2Policy } from "./fixtures/proposal-pricing-v2.mjs";
const require = createRequire(import.meta.url), ts = require("typescript"), React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (name, ...args) { return originalResolve.call(this, name.startsWith("@/") ? path.resolve("src", name.slice(2)) : name, ...args); };
const compile = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText, filename);
require.extensions[".ts"] = compile; require.extensions[".tsx"] = compile;
require.extensions[".css"] = module => { module.exports = new Proxy({}, { get: (_, key) => String(key) }); };
const { ProposalSimulator } = require("../src/components/erp/broker/proposal-simulator.tsx");
const { SmartPaymentAssistant } = require("../src/components/erp/broker/smart-payment-assistant.tsx");
function* walk(node) { if (Array.isArray(node)) { for (const child of node) yield* walk(child); return; } if (!React.isValidElement(node)) return; yield node; yield* walk(node.props.children); }
const text = node => Array.isArray(node) ? node.map(text).join("") : React.isValidElement(node) ? text(node.props.children) : node == null || typeof node === "boolean" ? "" : String(node);
function harness(Component, props) {
  const values = [], refs = []; let tree;
  const render = () => {
    const oldState = React.useState, oldRef = React.useRef; let s = 0, r = 0;
    React.useState = initial => { const i = s++; if (!(i in values)) values[i] = typeof initial === "function" ? initial() : initial; return [values[i], value => { values[i] = typeof value === "function" ? value(values[i]) : value; }]; };
    React.useRef = initial => refs[r++] ??= { current: initial };
    try { tree = Component(props); } finally { React.useState = oldState; React.useRef = oldRef; }
    if (refs[0]) refs[0].current = { reportValidity: () => true };
    return tree;
  };
  const find = predicate => { const item = [...walk(tree)].find(predicate); assert.ok(item, "Expected element"); return item; };
  render();
  return { render, find, props, all: predicate => [...walk(tree)].filter(predicate), html: () => renderToStaticMarkup(tree) };
}
const policy = structuredClone(pricingV2Policy);
policy.parameters.proposal_plans.flex.entry_discount_max_pct = .1;
policy.parameters.proposal_plans.flex.entry_discount_max_installments = 6;
policy.down_payment_interest_rate = 0;
policy.parameters.down_payment_options = [{ installments: 6, monthly_interest_rate: 0 }];
policy.parameters.proposal_plans.investidor.entry_discount_max_pct = .1;
policy.parameters.proposal_plans.investidor.entry_discount_max_installments = 6;
policy.parameters.proposal_plans.investidor.construction_start_rule = "after_entry";
policy.parameters.block_interest_rates = { C: .003 };
const unit = { id: "unit", project_id: "project", unit_code: "A01", area: 360, list_price: 396000, price_per_sqm: 1100 };
const loaded = { units: [unit], crm: { records: [{ id: "lead", project_id: "project", person_name: "Cliente de teste", record_status: "aberta" }] },
  data: { projects: [{ id: "project", name: "Projeto de teste" }] }, commerce: { lead_policies: [], policies: [policy] } };
for (const [corporate, block] of [[false, "A"], [true, "A"], [false, "C"], [true, "C"]]) {
  const selectedUnit = { ...unit, block_code: block };
  const scopedLoaded = { ...loaded, units: [selectedUnit] };
  const parent = harness(ProposalSimulator, { loaded: scopedLoaded, initialLeadId: "lead", initialUnitId: "unit", close() {}, async done() {}, ...(corporate ? { sales: { units: [selectedUnit], policies: [policy] } } : {}) });
  const childProps = parent.find(node => node.type === SmartPaymentAssistant).props;
  let applied;
  const child = harness(SmartPaymentAssistant, { ...childProps, onApply(option) { applied = option; childProps.onApply(option); } });
  child.find(node => node.props.name === "smart_target_monthly").props.onValueChange(2800); child.render();
  child.find(node => node.type === "button" && text(node) === "Encontrar alternativas").props.onClick(); child.render();
  const choices = child.all(node => node.type === "button" && text(node) === "Usar esta alternativa");
  assert.equal(choices.length, 3);
  for (const choice of choices) {
    choice.props.onClick(); parent.render();
    const document = parent.find(node => typeof node.type === "function" && node.type.name === "BrokerPdfActions").props.getDocument();
    assert.equal(document.commercial_plan, applied.commercialPlan);
    assert.equal(document.sale_price, applied.input.salePrice);
    assert.deepEqual(document.payment_plan, applied.rows, `${corporate ? "Corporate" : "Broker"}: applying a choice must preserve every amount and date`);
    assert.equal(document.customer_name, "Cliente de teste");
    if (block === "C") assert.equal(document.monthly_interest_rate, .003, "Quadra C must persist the displayed financing rate");
  }
  child.render(); assert.match(child.html(), /aplicada/);
  child.props.baseAmount = 450000; child.render();
  assert.equal(child.all(node => node.type === "article").length, 0, "Price change hides stale options");
  child.props.policy = { ...policy, parameters: {} }; child.render();
  assert.equal(child.all(node => node.type === "article").length, 0, "Policy change hides stale options");
}
const expired = { ...loaded, commerce: { lead_policies: [], policies: [{ ...policy, valid_until: "2000-01-01" }] } };
const blocked = harness(ProposalSimulator, { loaded: expired, initialLeadId: "lead", initialUnitId: "unit", close() {}, async done() {} });
assert.equal(blocked.find(node => node.type === SmartPaymentAssistant).props.policy, undefined);
console.log("Smart assistant: all alternatives reproduce broker/corporate documents; stale results and expired policies blocked; no proposal submitted.");
