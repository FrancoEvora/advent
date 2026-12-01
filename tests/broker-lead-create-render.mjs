// Real component renders and handlers with synthetic data; no remote requests or customers.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire, Module } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript"), React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const originalResolve = Module._resolveFilename, originalLoad = Module._load;
Module._resolveFilename = function (name, ...args) { return originalResolve.call(this, name.startsWith("@/") ? path.resolve("src", name.slice(2)) : name, ...args); };
const compile = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText, filename);
require.extensions[".ts"] = compile;
require.extensions[".tsx"] = compile;
require.extensions[".css"] = module => { module.exports = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) }; };

const calls = [];
let response = async () => ({ data: { id: "new-lead", created: true }, error: null });
let available = true, refreshed, reloads = 0;
const client = { rpc(name, payload) { calls.push({ name, payload }); return response(); } };
Module._load = function (name, ...args) {
  if (name === "@/lib/supabase") return { getSupabase: () => available ? client : null };
  if (name === "./load-broker-data" && args[0]?.filename?.endsWith("broker-workspace.tsx")) return { loadBrokerData: async () => { reloads++; return refreshed; } };
  return originalLoad.call(this, name, ...args);
};
const { BrokerLeadModal } = require("../src/components/erp/broker/broker-lead-modal.tsx");
const { BrokerLeads, BrokerFunnel } = require("../src/components/erp/broker/broker-leads.tsx");
const { BrokerWorkspace } = require("../src/components/erp/broker/broker-workspace.tsx");
const { BrokerProposalModal } = require("../src/components/erp/broker/broker-proposal-modal.tsx");
const membership = { organization_id: "organization", user_id: "actor", role: "corretor", active: true };
const session = { user: { id: "actor" }, access_token: "synthetic-only" };
const loaded = {
  data: { session, membership, projects: [{ id: "project", name: "Projeto sintético", active: true }], profile: { full_name: "Corretor sintético" } },
  crm: { records: [], assignments: [], actions: [], pipelines: [], stages: [] },
  commerce: { responsibles: [], proposals: [], policies: [], lead_policies: [] },
  units: [], agencies: [], activities: [],
};
const props = { loaded, close() {}, async done() {} };
let html = renderToStaticMarkup(React.createElement(BrokerLeadModal, props));
for (const text of ["Novo lead", "Nome do cliente", "Telefone / WhatsApp", "E-mail (opcional)", "Empreendimento", "vinculado automaticamente a você", "Corretor sintético"]) assert.ok(html.includes(text), text);
assert.match(html.match(/<input[^>]*name="person_name"[^>]*>/)?.[0] || "", /required/);
assert.match(html.match(/<input[^>]*name="phone"[^>]*>/)?.[0] || "", /required/);
assert.match(html.match(/<input[^>]*name="email"[^>]*>/)?.[0] || "", /type="email"/);
assert.ok(!/required/.test(html.match(/<input[^>]*name="email"[^>]*>/)?.[0] || ""));
assert.ok(!/name="(broker_user_id|owner_user_id|created_by)"/.test(html));
assert.match(html, /value="project" selected=""/);
const noProjects = { ...loaded, data: { ...loaded.data, projects: [] } };
html = renderToStaticMarkup(React.createElement(BrokerLeadModal, { ...props, loaded: noProjects }));
assert.ok(html.includes("Nenhum empreendimento está disponível"));
assert.match(html, /type="submit"[^>]*disabled=""/);
const multipleProjects = { ...loaded, data: { ...loaded.data, projects: [...loaded.data.projects, { id: "other", name: "Segundo projeto", active: true }, { id: "inactive", name: "Projeto inativo", active: false }] } };
html = renderToStaticMarkup(React.createElement(BrokerLeadModal, { ...props, loaded: multipleProjects }));
assert.match(html, /value="" selected=""/);
assert.ok(!html.includes("Projeto inativo"));

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function mount(Component, componentProps, initial = {}) {
  const state = { ...initial }, refs = [];
  return {
    state,
    render() {
      const originals = { useState: React.useState, useRef: React.useRef, useEffect: React.useEffect, useCallback: React.useCallback };
      let stateIndex = 0, refIndex = 0;
      React.useState = value => {
        const i = stateIndex++;
        if (!(i in state)) state[i] = typeof value === "function" ? value() : value;
        return [state[i], next => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
      };
      React.useRef = value => refs[refIndex++] ||= { current: value };
      React.useEffect = () => {};
      React.useCallback = callback => callback;
      try { return Component(componentProps); } finally { Object.assign(React, originals); }
    },
  };
}
const originalFormData = globalThis.FormData;
globalThis.FormData = class { constructor(fields) { this.fields = fields; } get(name) { return this.fields[name] ?? null; } };
const valid = { person_name: "  Cliente   sintético  ", phone: "(11) 98888-7777", email: "  TEST@EXAMPLE.INVALID ", project_id: "project", owner_user_id: "somebody-else", broker_user_id: "somebody-else" };
const submit = (component, fields = valid) => nodes(component.render()).find(node => node.type === "form").props.onSubmit({ preventDefault() {}, currentTarget: fields });
const alerts = component => nodes(component.render()).filter(node => node.props?.role === "alert").map(node => node.props.children).join(" ");
try {
  const completed = [];
  const form = mount(BrokerLeadModal, { ...props, done: async result => completed.push(result) });
  await submit(form);
  assert.deepEqual(completed, [{ id: "new-lead", created: true }]);
  assert.equal(calls[0].name, "create_broker_lead");
  assert.deepEqual(Object.keys(calls[0].payload).sort(), ["p_email", "p_organization_id", "p_person_name", "p_phone", "p_project_id", "p_request_id"].sort());
  assert.equal(calls[0].payload.p_person_name, "Cliente sintético");
  assert.equal(calls[0].payload.p_email, "test@example.invalid");
  assert.equal(calls[0].payload.p_organization_id, "organization");
  assert.match(calls[0].payload.p_request_id, /^[0-9a-f-]{36}$/);
  await submit(form);
  assert.equal(calls.length, 1, "Successful form cannot be submitted twice");

  for (const invalid of [{ person_name: " " }, { person_name: "x".repeat(181) }, { phone: "abc" }, { phone: "111" }, { phone: "+1234567890123456" }, { email: "invalid-email" }, { project_id: "unavailable-project" }, { project_id: "" }]) {
    calls.length = 0;
    const invalidForm = mount(BrokerLeadModal, props);
    await submit(invalidForm, { ...valid, ...invalid });
    assert.equal(calls.length, 0);
    assert.ok(alerts(invalidForm), "Invalid fields have a visible explanation");
  }
  for (const phone of ["011988887777", "5511988887777", "+1 (212) 555-1234", "00 44 20 1234 5678"]) {
    calls.length = 0;
    await submit(mount(BrokerLeadModal, props), { ...valid, phone });
    assert.equal(calls.length, 1, "Accept the national and international formats supported by the server");
  }

  calls.length = 0;
  response = async () => ({ error: { message: "Falha temporária de conexão." }, data: null });
  const retry = mount(BrokerLeadModal, props);
  await submit(retry); await submit(retry);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].payload.p_request_id, calls[1].payload.p_request_id, "Retry uses the same idempotency key");
  assert.match(alerts(retry), /Falha temporária/);
  await submit(retry, { ...valid, phone: "(11) 97777-6666" });
  assert.notEqual(calls[2].payload.p_request_id, calls[1].payload.p_request_id, "Changed data starts a new request");

  calls.length = 0;
  let resolvePending;
  response = () => new Promise(resolve => { resolvePending = resolve; });
  const pending = mount(BrokerLeadModal, props);
  const first = submit(pending);
  await submit(pending);
  assert.equal(calls.length, 1, "Two immediate submissions send one RPC");
  assert.ok(nodes(pending.render()).find(node => node.type === "fieldset").props.disabled);
  resolvePending({ data: { id: "new-lead", created: true }, error: null });
  await first;

  calls.length = 0;
  response = async () => ({ data: { id: "existing-own-lead", created: false, duplicate: true }, error: null });
  const duplicate = [];
  await submit(mount(BrokerLeadModal, { ...props, done: async result => duplicate.push(result) }), { ...valid, email: "" });
  assert.deepEqual(duplicate, [{ id: "existing-own-lead", created: false }]);
  assert.equal(calls[0].payload.p_email, null);

  calls.length = 0; available = false;
  const offline = mount(BrokerLeadModal, props);
  await submit(offline);
  assert.equal(calls.length, 0);
  assert.match(alerts(offline), /Serviço indisponível/);
  available = true;

  // Drive the actual workspace callbacks: refresh, reset filters, open lead and link a proposal.
  const created = { id: "new-lead", person_name: "Cliente sintético", record_status: "aberta", phone: "11988887777", broker_user_id: "actor", owner_user_id: "actor", project_id: "project", created_at: "2026-12-01T12:00:00Z" };
  refreshed = { ...loaded, crm: { ...loaded.crm, records: [created] } };
  const workspace = mount(BrokerWorkspace, { session, membership, initialSection: "leads" }, { 1: loaded });
  let tree = workspace.render();
  const leads = nodes(tree).find(node => node.type === BrokerLeads);
  leads.props.createLead();
  tree = workspace.render();
  const modal = nodes(tree).find(node => node.type === BrokerLeadModal);
  assert.ok(modal, "Lead creation is reachable from the portfolio");
  await modal.props.done({ id: created.id, created: true });
  tree = workspace.render();
  assert.equal(reloads, 1);
  assert.equal(nodes(tree).filter(node => node.type === BrokerLeadModal).length, 0);
  const updatedLeads = nodes(tree).find(node => node.type === BrokerLeads);
  assert.equal(updatedLeads.props.loaded.crm.records[0].id, created.id);
  assert.notEqual(updatedLeads.key, leads.key, "Reset previous search filters so the new lead is visible");
  assert.ok(nodes(tree).some(node => node.props?.role === "status" && String(node.props.children).includes("vinculado à sua carteira")));
  const detail = nodes(tree).find(node => node.props?.role === "dialog");
  assert.equal(detail.props["aria-label"], "Atendimento de Cliente sintético");
  nodes(detail).find(node => node.type === "button" && node.props.children === "Proposta e reserva").props.onClick();
  const proposal = nodes(workspace.render()).find(node => node.type === BrokerProposalModal);
  assert.equal(proposal.props.initialLeadId, created.id);

  const funnelWorkspace = mount(BrokerWorkspace, { session, membership, initialSection: "pipelines" }, { 1: loaded });
  nodes(funnelWorkspace.render()).find(node => node.type === BrokerFunnel).props.createLead();
  const funnelModal = nodes(funnelWorkspace.render()).find(node => node.type === BrokerLeadModal);
  await funnelModal.props.done({ id: created.id, created: false });
  tree = funnelWorkspace.render();
  assert.ok(nodes(tree).some(node => node.type === BrokerLeads));
  assert.ok(nodes(tree).some(node => node.props?.role === "status" && String(node.props.children).includes("já está na sua carteira")));
  console.log("Broker lead: required fields, allowed projects, self-assignment payload, duplicate handling, retry, concurrent submit, portfolio refresh and proposal selection passed");
} finally {
  globalThis.FormData = originalFormData;
  Module._load = originalLoad;
  Module._resolveFilename = originalResolve;
}
