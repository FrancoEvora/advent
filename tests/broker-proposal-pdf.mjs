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

const {pricingV2Policy,pricingV2Input}=await import('./fixtures/proposal-pricing-v2.mjs');
const {quoteProposalPlan,buildProposalPlan}=require('../src/lib/proposal-plans.ts');
const money=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
for(const code of ['a_vista','safra','investidor','flex']){
 const pricing=quoteProposalPlan({baseAmount:100000,commercialPlan:code,policy:pricingV2Policy,balloonCount:2,constructionCount:1});
 const input=pricingV2Input(code,pricing),rows=buildProposalPlan(input);assert.ok(rows.length);
 const file=path.join(output,`conferencia-v2-${code}.pdf`);
 fs.writeFileSync(file,await createBrokerProposalPdf({customer_name:'Cliente sintético',project_name:'Projeto de teste',unit_code:'TESTE-V2',area:300,commercial_plan:code,sale_price:pricing.net_amount,down_payment:input.downPayment,balloon_total:input.balloonTotal,monthly_interest_rate:input.monthlyRate,indexer:code==='a_vista'?null:'IPCA',amortization_method:'price',plan_terms:{pricing,balloon_count:input.balloonCount,construction_count:input.constructionCount,construction_total:input.constructionTotal},payment_plan:rows}));
 const text=execFileSync('pdftotext',[file,'-'],{encoding:'utf8'}).replace(/\s+/g,' ');
 assert.match(text,/Preço-base: R\$ 100\.000,00/);
 assert.ok(text.includes(`Valor líquido do imóvel: ${money.format(pricing.net_amount).replace(/\s+/g,' ')}`));
 if(code==='a_vista'){
  assert.match(text,/Desconto do plano: R\$ 18\.000,00/);assert.match(text,/Pagamento único à vista: R\$ 82\.000,00/);assert.ok(!/Price|SACOC|IPCA|Taxa de juros mensal|0 meses/.test(text));
 }
 if(code==='safra'){
  assert.match(text,/Desconto do plano: R\$ 6\.666,67/);assert.match(text,/2 balões anuais/);assert.ok(!/Price|Taxa de juros mensal/.test(text));
 }
 if(code==='investidor'){
  assert.match(text,/Obras antes do desconto: R\$ 20\.000,00\. Desconto: R\$ 2\.000,00/);assert.match(text,/Durante as obras: R\$ 18\.000,00/);assert.match(text,/Saldo a financiar após as obras: R\$ 70\.000,00/);assert.match(text,/240 mensais do saldo/);
 }
 if(code==='flex'){
  assert.match(text,/Capital dos balões: R\$ 20\.000,00/);assert.match(text,/Juros dos balões:/);assert.match(text,/Total dos balões com juros:/);assert.match(text,/Capital: R\$ 10\.000,00/);assert.match(text,/juros compostos até cada vencimento/);assert.ok(!text.includes('Balões são nominais'));
 }
 console.log(JSON.stringify({commercialPlan:code,file,pages:(await PDFDocument.load(fs.readFileSync(file))).getPageCount()}));
}

const entryPolicy = structuredClone(pricingV2Policy);
for (const code of ['flex', 'investidor']) {
  Object.assign(entryPolicy.parameters.proposal_plans[code], { entry_discount_max_pct: .1, entry_discount_max_installments: 6 });
  const quote = quoteProposalPlan({ baseAmount: 100000, commercialPlan: code, policy: entryPolicy, constructionCount: 1, downCount: 1, downPaymentPercent: 10 });
  const input = { ...pricingV2Input(code, quote), downPayment: quote.entry_net_amount };
  const rows = buildProposalPlan(input); assert.ok(rows.length);
  const file = path.join(output, `entry-discount-${code}.pdf`);
  fs.writeFileSync(file, await createBrokerProposalPdf({ customer_name: 'Cliente sintético', project_name: 'Projeto de teste', unit_code: 'ENTRY-TEST', area: 300, commercial_plan: code, sale_price: quote.net_amount, down_payment: input.downPayment, balloon_total: input.balloonTotal, monthly_interest_rate: input.monthlyRate, indexer: 'IPCA', amortization_method: 'price', plan_terms: { pricing: quote, construction_total: input.constructionTotal }, payment_plan: rows }));
  const text = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
  assert.match(text, /Entrada antes do desconto: R\$ 10\.000,00/);
  assert.match(text, /Desconto na entrada: R\$ 1\.000,00/);
  assert.match(text, /Entrada a pagar: R\$ 9\.000,00/);
  assert.match(text, /sem aumentar o saldo financiado/);
  if (code === 'investidor') {
    assert.match(text, /Desconto total das etapas: R\$ 3\.000,00/);
    assert.match(text, /Saldo a financiar após as obras: R\$ 70\.000,00/);
  }
}
console.log('PDFs separate gross entry, entry discount, net entry and works discounts while preserving the financed balance.');

const parallelQuote = quoteProposalPlan({ baseAmount: 100000, commercialPlan: 'flex', policy: entryPolicy, downCount: 6, downPaymentPercent: 10 });
const parallelInput = { ...pricingV2Input('flex', parallelQuote), downPayment: parallelQuote.entry_net_amount, downCount: 6, downDue: '2027-03-02', firstDue: '2027-03-02', financingStartRule: 'proposal_plus_30_days', scheduleReferenceDate: '2027-01-31', graceMonths: 0 };
const parallelRows = buildProposalPlan(parallelInput);
const parallelDoc = { customer_name: 'Cliente sintético', project_name: 'Projeto de teste', unit_code: 'PARALLEL-TEST', area: 300, commercial_plan: 'flex', sale_price: parallelQuote.net_amount, down_payment: parallelInput.downPayment, balloon_total: parallelInput.balloonTotal, monthly_interest_rate: parallelInput.monthlyRate, indexer: 'IPCA', amortization_method: 'price', plan_terms: { pricing: parallelQuote, financing_start_rule: parallelInput.financingStartRule, schedule_reference_date: parallelInput.scheduleReferenceDate, first_due: parallelInput.firstDue }, payment_plan: parallelRows };
const parallelFile = path.join(output, 'flex-parallel-start.pdf');
fs.writeFileSync(parallelFile, await createBrokerProposalPdf(parallelDoc));
const parallelText = execFileSync('pdftotext', [parallelFile, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
assert.match(parallelText, /Primeira mensal em 02\/03\/2027, 30 dias após a data da proposta/);
assert.match(parallelText, /Entrada parcelada e mensais são pagas em paralelo/);
const firstMonthTotal = parallelRows.filter(row => row.due_date.startsWith('2027-03')).reduce((sum, row) => sum + row.amount, 0);
assert.ok(parallelText.includes(`Total previsto em 03/2027: ${money.format(firstMonthTotal).replace(/\s+/g, ' ')}`));
const { proposalFinancingStartDescription } = require('../src/lib/proposal-payment-label.ts');
assert.equal(proposalFinancingStartDescription({ ...parallelDoc, plan_terms: { pricing: parallelQuote } }), null);
console.log('PDF records the fixed first due date and the combined first-month commitment; legacy documents keep their saved terms.');

const sequentialQuote = quoteProposalPlan({ baseAmount: 100000, commercialPlan: 'investidor', policy: entryPolicy, constructionCount: 24, downCount: 6, downPaymentPercent: 10 });
const sequentialInput = { ...pricingV2Input('investidor', sequentialQuote), downPayment: sequentialQuote.entry_net_amount, downCount: 6, downDue: '2096-01-31', constructionCount: 24, constructionFirstDue: '2096-07-30', firstDue: '2098-07-30', constructionStartRule: 'after_entry', monthlyRate: .006 };
const sequentialRows = buildProposalPlan(sequentialInput); assert.ok(sequentialRows.length);
const sequentialDoc = { customer_name: 'Cliente sintético', project_name: 'Projeto de teste', unit_code: 'SEQUENTIAL-TEST', area: 300, commercial_plan: 'investidor', sale_price: sequentialQuote.net_amount, down_payment: sequentialInput.downPayment, balloon_total: 0, monthly_interest_rate: .006, indexer: 'IPCA', amortization_method: 'price', plan_terms: { pricing: sequentialQuote, construction_total: sequentialInput.constructionTotal, construction_start_rule: 'after_entry' }, payment_plan: sequentialRows };
const sequentialFile = path.join(output, 'constructor-sequential-stages.pdf');
fs.writeFileSync(sequentialFile, await createBrokerProposalPdf(sequentialDoc));
const sequentialText = execFileSync('pdftotext', [sequentialFile, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
assert.match(sequentialText, /Etapas em sequência: entrada, parcelas de obras e saldo financiado/);
assert.match(sequentialText, /Primeira parcela de obras em 30\/07\/2096/);
assert.match(sequentialText, /Primeira mensal do saldo em 30\/07\/2098/);
assert.ok(!sequentialText.includes('eventual coincidência entre entrada e obras'));
assert.equal(proposalFinancingStartDescription({ ...sequentialDoc, plan_terms: { pricing: sequentialQuote } }), null);
console.log('Sequential Constructor PDF preserves the agreed stage dates; historical documents retain their original schedule.');

for (const doc of [annualSafraDoc, {customer_name:'Cliente teste',project_name:'Solaris',unit_code:'C06',area:360,sale_price:396000,down_payment:39600,balloon_total:38400,monthly_interest_rate:.003,indexer:'IPCA',amortization_method:'price',commercial_plan:'investidor',payment_plan:investorRows}]) {
 const bytes=await createBrokerProposalPdf(doc,true);
 const file=path.join(output,`simplificada-${doc.commercial_plan}.pdf`);fs.writeFileSync(file,bytes);
 const extracted=execFileSync('pdftotext',[file,'-'],{encoding:'utf8'}).replace(/\s+/g,' ');
 assert.match(extracted,/RESUMO COMERCIAL/);assert.match(extracted,/Correção: IPCA/);assert.match(extracted,/BALÕES/);
 assert.ok(!extracted.includes('CRONOGRAMA DE PAGAMENTOS'));
 assert.ok((await PDFDocument.load(bytes)).getPageCount()<=2);
 for(const row of doc.payment_plan.filter(row=>row.installment_type==='balao')) assert.ok(extracted.includes(row.due_date.split('-').reverse().join('/')));
 console.log(JSON.stringify({simplified:file}));
}
