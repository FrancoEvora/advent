// UI regression with synthetic API fixtures: never authenticates or writes production data.
// Build first, then run with QA_NODE_MODULES and optional QA_CHROMIUM / TEST_BASE_URL.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { chromium } = await import(process.env.QA_NODE_MODULES ? pathToFileURL(path.join(process.env.QA_NODE_MODULES, "playwright/index.mjs")).href : "playwright");
const base = process.env.TEST_BASE_URL || "http://127.0.0.1:3101";
const server = process.env.TEST_BASE_URL ? null : spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "3101"], { stdio: "pipe" });
const serverErrors = [];
server?.stderr.on("data", data => serverErrors.push(data.toString()));
process.on("exit", () => server?.kill());
const output = await mkdtemp(path.join(tmpdir(), "broker-workspace-"));
const actor = "00000000-0000-4000-a000-000000000001";
const org = "00000000-0000-4000-a000-000000000002";
const project = "00000000-0000-4000-a000-000000000003";
const now = new Date().toISOString();
const membership = { organization_id: org, user_id: actor, role: "corretor", active: true };
const stages = [["novo", "Novo lead"], ["contato", "Tentativa de contato"], ["qualificacao", "Qualificação SDR"], ["visita", "Visita agendada"], ["proposta", "Proposta enviada"], ["ganho", "Venda concluída"]].map(([code, name], position) => ({ id: code, name, code, position, pipeline_id: "pipeline", active: true, is_won: code === "ganho", is_lost: false }));
const records = [["lead-sdr", "João Sintético", "qualificacao"], ["lead-approved", "Márcia Sintética", "proposta"], ["lead-pending", "Pedro Sintético", "proposta"], ["lead-agency", "Lead da imobiliária", "novo"]].map(([id, person_name, stage]) => ({ id, person_name, organization_id: org, project_id: project, pipeline_id: "pipeline", stage, stage_id: stage, record_status: "aberta", broker_user_id: id === "lead-agency" ? "another-broker" : actor, created_at: now, updated_at: now, temperature: "morno", lead_score: 10, tags: [], phone: "00000000000", notes: null }));
const proposals = [
  { id: "proposal-approved", crm_record_id: "lead-approved", approval_status: "aprovada", status: "aprovada", proposal_number: "TEST-APPROVED", unit_code: "TEST-A01" },
  { id: "proposal-pending", crm_record_id: "lead-pending", approval_status: "pendente", status: "submetida", proposal_number: "TEST-PENDING", unit_code: "TEST-A02" },
];
const activities = [
  { id: "appointment", title: "Visita sintética", status: "pendente", starts_at: now, due_at: now, related_type: "crm_record", related_id: "lead-sdr", owner_user_id: actor },
  { id: "personal", title: "Planejamento pessoal", status: "pendente", starts_at: now, due_at: now, related_type: null, related_id: null, owner_user_id: actor },
];
const commerce = {
  pipelines: [{ id: "pipeline", name: "Funil comercial", is_default: true }], stages,
  responsibles: [{ id: actor, full_name: "Corretor sintético" }], lead_policies: [], proposals,
  policies: [{ id: "policy", project_id: project, name: "Política sintética", is_default: true, min_down_payment_pct: 0.1, max_installments: 180, monthly_interest_rate: 0.0033, reservation_validity_hours: 24, indexer: "IPCA", grace_months: 0, balloon_frequency_months: 12, balloon_limit_pct: 0.4, allow_down_payment_installments: true, max_down_payment_installments: 6, down_payment_frequency_days: 30, down_payment_interest_rate: 0.0033, parameters: { annual_balloon_max_count: 4, interest_rate_tiers: [{ max_installments: 96, monthly_interest_rate: 0.0033 }, { max_installments: 120, monthly_interest_rate: 0.005 }, { max_installments: 180, monthly_interest_rate: 0.006 }], down_payment_options: [{ installments: 3, monthly_interest_rate: 0 }, { installments: 6, monthly_interest_rate: 0.0033 }] } }],
};
const units = [{ id: "unit", project_id: project, unit_code: "TEST-A03", lot_number: "03", block_code: "A", area: 300, list_price: 300000 }];
const payloads = [];
const unexpected = [];
let browser;
let inspectedPage;
try {
  if (server) {
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      try { if ((await fetch(base)).ok) { ready = true; break; } } catch { /* startup */ }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(ready, `Server did not start: ${serverErrors.join("")}`);
  }
  browser = await chromium.launch({ headless: true, ...(process.env.QA_CHROMIUM ? { executablePath: process.env.QA_CHROMIUM } : {}), args: ["--no-sandbox", "--single-process", "--no-zygote", "--disable-gpu"], ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } } : {}) });
  const context = await browser.newContext({ viewport: { width: 1536, height: 960 }, ignoreHTTPSErrors: true, serviceWorkers: "block" });
  await context.addInitScript(({ actor, now }) => {
    const session = { access_token: "synthetic-test-token", refresh_token: "synthetic-test-refresh", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: "bearer", user: { id: actor, email: "synthetic@example.invalid", aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: now } };
    localStorage.setItem("sb-qsdffayasuzsmngteika-auth-token", JSON.stringify(session));
  }, { actor, now });
  await context.route("**/*.supabase.co/**", async route => {
    const request = route.request(), url = new URL(request.url()), resource = url.pathname.split("/").at(-1);
    const rpc = url.pathname.includes("/rpc/");
    let result;
    if (rpc) {
      const body = request.postDataJSON();
      if (resource === "get_broker_attendance_context") result = { projects: [{ id: project, name: "Empreendimento sintético" }], units, agencies: [{ id: "agency", name: "Imobiliária sintética" }] };
      else if (resource === "get_broker_commercial_context") result = commerce;
      else if (resource === "get_broker_lead_insights") result = { last_message: "Mensagem sintética para revisão", updated_at: now };
      else if (resource === "submit_broker_proposal") {
        payloads.push({ resource, body });
        result = { id: body.p_request_id, number: "TEST-SUBMITTED" };
      } else if (resource === "save_broker_appointment") {
        payloads.push({ resource, body });
        activities.push({ id: "new-appointment", title: body.p_title, status: body.p_status, related_type: body.p_record_id ? "crm_record" : null, related_id: body.p_record_id, starts_at: body.p_starts_at, due_at: body.p_due_at, owner_user_id: actor });
        result = "new-appointment";
      } else if (resource === "move_broker_lead_stage") {
        payloads.push({ resource, body });
        const lead = records.find(row => row.id === body.p_record_id);
        lead.stage_id = body.p_stage_id; lead.stage = body.p_stage_id;
        result = null;
      } else unexpected.push(resource);
    } else if (request.method() === "GET") {
      const emptyTables = ["crm_actions", "crm_lead_assignments", "crm_marketing_assets", "crm_asset_folders", "document_attachments", "communication_links", "marketing_assets"];
      if (resource === "organization_members") result = membership;
      else if (resource === "organizations") result = { id: org, name: "Organização sintética" };
      else if (resource === "profiles") result = { id: actor, full_name: "Corretor sintético" };
      else if (resource === "crm_records") result = records;
      else if (resource === "user_activities") result = activities;
      else if (emptyTables.includes(resource)) result = [];
      else unexpected.push(resource);
    } else unexpected.push(`${request.method()} ${resource}`);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(result ?? null) });
  });
  await context.route("**/api/**", route => {
    unexpected.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  const page = await context.newPage(), errors = [];
  inspectedPage = page;
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${base}/crm`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Leads e clientes potenciais", exact: true }).waitFor();
  assert.equal(await page.locator("tbody tr").count(), 4);
  const search = page.getByRole("searchbox", { name: "Buscar por nome", exact: true });
  await search.fill("  joao  ");
  assert.equal(await page.locator("tbody tr").count(), 1);
  assert.equal(await page.getByRole("button", { name: "Insights IA", exact: true }).count(), 1);
  await page.getByRole("button", { name: "Encaminhar proposta", exact: true }).click();
  const proposalDialog = page.getByRole("dialog", { name: "Monte a proposta com o cliente" });
  assert.equal(await proposalDialog.getByRole("combobox", { name: "Lead vinculado", exact: true }).inputValue(), "lead-sdr");
  await proposalDialog.getByRole("searchbox", { name: "Buscar lead por nome" }).fill("marcia");
  await proposalDialog.getByRole("combobox", { name: "Lead vinculado", exact: true }).selectOption("lead-approved");
  await proposalDialog.getByLabel("Lote disponível").selectOption("unit");
  const assistant = proposalDialog.getByRole("group", { name: "Simulação inteligente por parcela" });
  await assistant.getByLabel("Parcela mensal pretendida", { exact: true }).fill("250000");
  await assistant.getByRole("button", { name: "Encontrar alternativas" }).click();
  assert.equal(await assistant.locator("article").count(), 3);
  assert.match(await assistant.innerText(), /Dentro da meta/);
  await assistant.getByRole("button", { name: "Usar esta alternativa" }).first().click();
  assert.match(await assistant.getByRole("status").innerText(), /aplicada/);
  assert.ok(await proposalDialog.getByRole("radio", { name: /Tabela Price/ }).isChecked());
  assert.equal(payloads.length, 0, "Selecting an option must not submit or reserve anything");
  await assistant.locator("article").first().screenshot({ path: path.join(output, "smart-card-desktop.png") });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await proposalDialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "No horizontal overflow on mobile");
    assert.ok(await assistant.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Smart options fit mobile width");
    await assistant.locator("article").first().screenshot({ path: path.join(output, `smart-card-${width}.png`) });
  }
  await assistant.getByText("Ajustar entrada e reforços disponíveis", { exact: true }).click();
  await assistant.getByLabel("Limitar o valor total da entrada", { exact: true }).check();
  await assistant.getByLabel("Considerar também opções com balões", { exact: true }).uncheck();
  await assistant.getByLabel("Parcela mensal pretendida", { exact: true }).fill("50000");
  assert.equal(await assistant.locator("article").count(), 0, "Changing constraints clears stale options");
  await assistant.getByRole("button", { name: "Encontrar alternativas" }).click();
  // The fixture requires 10% entry: a zero-entry budget has no legal composition.
  assert.match(await assistant.innerText(), /Nenhuma composição atende/);
  assert.equal(await assistant.locator("article").count(), 0);
  assert.equal(payloads.length, 0);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: "passed", source: "synthetic API fixtures", browserErrors: errors, screenshots: output }));
} catch (error) {
  if (inspectedPage) { console.error(await inspectedPage.locator("body").ariaSnapshot()); await inspectedPage.screenshot({ path: path.join(output, "failure.png") }); console.error(`Screenshot: ${output}/failure.png`); }
  throw error;
} finally { await browser?.close(); server?.kill(); }
