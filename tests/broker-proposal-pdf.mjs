// Generate synthetic PDFs only; no customer records or external deliveries.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { createBrokerProposalPdf } = require("../src/lib/broker-proposal-pdf.ts");
const { buildBrokerPlan, calendarMonth } = require("../src/lib/broker-payment-plan.ts");
const { PDFDocument } = require("pdf-lib");
const output = fs.mkdtempSync(path.join(os.tmpdir(), "broker-pdf-"));
for (const months of [3, 96, 360]) {
  const balloonCount = months >= 96 ? 8 : 0, balloonTotal = balloonCount ? 60000 : 0;
  const payment_plan = buildBrokerPlan({ salePrice: 150000, downPayment: 30000, downCount: 3, downDue: "2027-01-31", downRate: 0, downFrequencyDays: 30, months, monthlyRate: 0.0033, method: "sacoc", firstDue: "2027-04-30", graceMonths: 0, balloonTotal, balloonCount, balloonFrequency: 12 });
  const bytes = await createBrokerProposalPdf({ customer_name: "João Sintético de Oliveira", project_name: "Empreendimento de teste", unit_code: "TEST-A01", area: 300, sale_price: 150000, down_payment: 30000, balloon_total: balloonTotal, monthly_interest_rate: 0.0033, indexer: "IPCA", amortization_method: "sacoc", payment_plan, conditions_text: "Condições sujeitas à aprovação. Nenhum envio foi efetuado." });
  const file = path.join(output, `conferencia-${months}.pdf`);
  fs.writeFileSync(file, bytes);
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() >= 1 && pdf.getPageCount() < 25);
  assert.match(pdf.getTitle(), /simples conferência/);
  const text = execFileSync("pdftotext", [file, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
  assert.match(text, /Índice de correção monetária: IPCA/);
  assert.match(text, /Índice Nacional de Preços ao Consumidor Amplo/);
  assert.equal((text.match(/\bBalão\b/g) || []).length, balloonCount);
  if (balloonCount) assert.match(text, /30\/03\/2035/);
  console.log(JSON.stringify({ file, pages: pdf.getPageCount(), bytes: bytes.length }));
}

// Investment stages and seasonal balloon dates must remain explicit in the document.
const investorRows=[];
const add=(installment_type,due_date,amount,phase)=>investorRows.push({installment_number:investorRows.length+1,installment_type,due_date,amount,phase});
for(let i=0;i<6;i++)add("entrada",calendarMonth("2027-01-31",i),6600,"entrada");
for(let i=0;i<24;i++)add("reforco",calendarMonth("2027-01-31",i),1700,"obras");
for(let i=0;i<180;i++)add("mensal",calendarMonth("2029-01-31",i),2811.55,"saldo");
for(let i=1;i<=4;i++)add("balao",calendarMonth("2027-01-31",i*6-1),9600,"obras");
const investorFile=path.join(output,"conferencia-investidor.pdf");
fs.writeFileSync(investorFile,await createBrokerProposalPdf({customer_name:"Cliente de teste",project_name:"Projeto de teste",unit_code:"TEST-B02",area:360,sale_price:396000,down_payment:39600,balloon_total:38400,monthly_interest_rate:.0075,indexer:"IPCA",amortization_method:"price",commercial_plan:"investidor",plan_terms:{construction_total:79200,construction_count:24,construction_first_due:"2027-01-31"},payment_plan:investorRows}));
const investorText=execFileSync("pdftotext",[investorFile,"-"],{encoding:"utf8"}).replace(/\s+/g," ");
assert.match(investorText,/Modalidade: Plano Investidor/);
assert.match(investorText,/Durante as obras: R\$ 79\.200,00/);
assert.match(investorText,/Saldo a financiar após as obras: R\$ 277\.200,00/);
assert.match(investorText,/24 parcelas de obras/);
assert.equal((investorText.match(/Balão de obras/g)||[]).length,4);
assert.ok(!investorText.includes("undefined"));
const safraFile=path.join(output,"conferencia-safra.pdf");
fs.writeFileSync(safraFile,await createBrokerProposalPdf({customer_name:"Cliente de teste",project_name:"Projeto de teste",unit_code:"TEST-C03",area:300,sale_price:100000,down_payment:10000,balloon_total:20000,monthly_interest_rate:0,indexer:"IPCA",amortization_method:"price",commercial_plan:"safra",plan_terms:{first_balloon_due:"2027-08-15"},payment_plan:[{installment_number:1,installment_type:"entrada",due_date:"2027-01-15",amount:10000},{installment_number:2,installment_type:"mensal",due_date:"2027-02-15",amount:70000},{installment_number:3,installment_type:"balao",due_date:"2027-08-15",amount:20000}]}));
const safraText=execFileSync("pdftotext",[safraFile,"-"],{encoding:"utf8"}).replace(/\s+/g," ");
assert.match(safraText,/Modalidade: Plano Safra/);
assert.match(safraText,/Balão de safra/);
assert.match(safraText,/15\/08\/2027/);
console.log(JSON.stringify({investorFile,safraFile}));

// Current Safra contains only an entry and up to four annual balloons. The earlier
// monthly Safra fixture above remains readable as a historical saved proposal.
assert.match(safraText,/Price/);
const annualSafraRows=[{installment_number:1,installment_type:"entrada",due_date:"2027-01-15",amount:10000},...Array.from({length:4},(_,i)=>({installment_number:i+2,installment_type:"balao",due_date:`${2028+i}-08-15`,amount:22500}))];
const annualSafraDoc={customer_name:"Cliente de teste",project_name:"Projeto de teste",unit_code:"TEST-D04",area:300,sale_price:100000,down_payment:10000,balloon_total:90000,monthly_interest_rate:0,indexer:"IPCA",amortization_method:"price",commercial_plan:"safra",plan_terms:{first_balloon_due:"2028-08-15",balloon_count:4},payment_plan:annualSafraRows};
const annualSafraFile=path.join(output,"conferencia-safra-anual.pdf");
fs.writeFileSync(annualSafraFile,await createBrokerProposalPdf(annualSafraDoc));
const annualSafraText=execFileSync("pdftotext",[annualSafraFile,"-"],{encoding:"utf8"}).replace(/\s+/g," ");
assert.match(annualSafraText,/Saldo em 4 balões anuais: R\$ 90\.000,00, sem juros/);
assert.match(annualSafraText,/sem parcelas mensais/);
assert.match(annualSafraText,/Entrada à vista: R\$ 10\.000,00/);
assert.match(annualSafraText,/correção monetária pelo índice informado permanece aplicável/);
assert.match(annualSafraText,/Índice Nacional de Preços ao Consumidor Amplo/);
assert.match(annualSafraText,/Total nominal do cronograma: R\$ 100\.000,00/);
assert.equal((annualSafraText.match(/Balão de safra/g)||[]).length,4);
assert.ok(!/Price|SACOC|Taxa de juros mensal|0 mensais/.test(annualSafraText));
const fullEntryFile=path.join(output,"conferencia-safra-entrada-integral.pdf");
fs.writeFileSync(fullEntryFile,await createBrokerProposalPdf({...annualSafraDoc,down_payment:100000,balloon_total:0,plan_terms:{balloon_count:0},payment_plan:[{installment_number:1,installment_type:"entrada",due_date:"2027-01-15",amount:100000}]}));
const fullEntryText=execFileSync("pdftotext",[fullEntryFile,"-"],{encoding:"utf8"}).replace(/\s+/g," ");
assert.match(fullEntryText,/Pagamento integral na entrada, sem juros/);
assert.ok(!/Price|SACOC|0 mensais/.test(fullEntryText));
console.log(JSON.stringify({annualSafraFile,fullEntryFile}));
