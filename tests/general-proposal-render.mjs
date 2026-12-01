// Synthetic React renders and persistence checks; no live customers or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire, Module} from 'node:module';
const require=createRequire(import.meta.url), ts=require('typescript'), React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const resolve=Module._resolveFilename;
Module._resolveFilename=function(name,...args){return resolve.call(this,name.startsWith('@/')?path.resolve('src',name.slice(2)):name,...args)};
const compile=(module,filename)=>module._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,filename);
require.extensions['.ts']=compile;require.extensions['.tsx']=compile;require.extensions['.css']=module=>{module.exports=new Proxy({},{get:(_,key)=>String(key)})};
const writes=[];let canonicalPlan;
const client={from(table){return {insert(payload){writes.push({table,payload});return {error:null,select(){return {single:async()=>({data:{...payload,id:'proposal',approval_status:'pendente',payment_plan:canonicalPlan || payload.payment_plan},error:null})}}}},update(){throw Error('Pending proposal must not be auto-approved')}}}};
const load=Module._load;
Module._load=function(name,...args){return name==='@/lib/supabase'?{getSupabase:()=>client}:load.call(this,name,...args)};
const {ProposalModalV52}=require('../src/components/erp/crm-v5/sales/proposal-modal-v52.tsx');
const {saveGeneralProposal}=require('../src/components/erp/crm-v5/sales/save-general-proposal.ts');
const {buildBrokerPlan}=require('../src/lib/broker-payment-plan.ts');
const {buildProposalPlan}=require('../src/lib/proposal-plans.ts');
const policy={id:'policy',project_id:'project',name:'Política',active:true,min_down_payment_pct:.1,max_installments:180,monthly_interest_rate:.006,indexer:'IPCA',grace_months:0,balloon_frequency_months:12,balloon_limit_pct:.4,allow_down_payment_installments:true,max_down_payment_installments:6,down_payment_frequency_days:30,down_payment_interest_rate:.0033,proposal_validity_days:5,max_discount_pct:.1,admin_approval_discount_pct:.05,parameters:{annual_balloon_max_count:4}};
const unit={id:'unit',project_id:'project',unit_code:'A01',area:300,list_price:360000,status:'disponivel'};
const data={organization:{id:'org'},session:{user:{id:'user'}},projects:[{id:'project',name:'Projeto'}],crmRecords:[{id:'lead',person_name:'Comprador teste'}]};
const sales={units:[unit],policies:[policy]};
const props={data,sales,initialUnitId:'unit',close(){},async reload(){}};
let html=renderToStaticMarkup(React.createElement(ProposalModalV52,props));
for(const label of ['Entrada (%)','Tabela Price','SACOC','Balões anuais','Juros automáticos','Saldo das mensais','Total do fluxo com juros','Ver cronograma completo','Gerar PDF de conferência','PDF por WhatsApp','PDF por e-mail','Proposta avulsa','Submeter proposta'])assert.ok(html.includes(label),label);
assert.ok(!html.includes('Encaminhar proposta e reservar lote'));
assert.ok(html.includes('36.000,00'));
// Preserve state across renders, drive real input handlers through captured setters.
const originalState=React.useState;const state=[],setters=[];let index=0;
React.useState=initial=>{const i=index++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;setters[i]=value=>state[i]=typeof value==='function'?value(state[i]):value;return[state[i],setters[i]]};
function render(){index=0;return renderToStaticMarkup(React.createElement(ProposalModalV52,props))}
try{
 render();setters[3](400000);html=render();assert.ok(html.includes('40.000,00'),'Entry percentage follows price');
 setters[5](6);setters[7](true);setters[12]('sacoc');html=render();
 for(const label of ['160.000,00','Última:','4º balão','Restaurar']){if(label!=='Restaurar')assert.ok(html.includes(label),label)}
 setters[6](6);html=render();assert.match(html,/<button(?=[^>]*disabled="")[^>]*>Submeter proposta<\/button>/,'Invalid balloons on short term cannot submit');
}finally{React.useState=originalState}
const plan=buildBrokerPlan({salePrice:360000,downPayment:36000,downCount:6,downDue:'2027-01-31',downRate:.0033,downFrequencyDays:30,months:180,monthlyRate:.006,method:'sacoc',firstDue:'2027-07-30',graceMonths:0,balloonTotal:144000,balloonCount:4,balloonFrequency:12});
canonicalPlan=plan.map((row,index)=>index===0?{...row,amount:row.amount-1}:row);
const form=new FormData();form.set('customer_name','Cliente avulso');form.set('conditions_text','Conferido');
await saveGeneralProposal(data,{...sales,policies:[{...policy,id:'different-policy',monthly_interest_rate:.01},policy]},{unitId:'unit',leadId:'',policyId:'policy',commercialPlan:'flex',price:360000,down:36000,downCount:6,downFirstDue:'2027-01-31',months:180,balloons:144000,balloonCount:4,firstDue:'2027-07-30',method:'sacoc',plan},form);
assert.equal(writes[0].payload.amortization_method,'sacoc');assert.equal(writes[0].payload.customer_name,'Cliente avulso');assert.equal(writes[0].payload.negotiation_policy_id,'policy');assert.deepEqual(writes[0].payload.payment_plan,plan);assert.equal(writes[1].payload.length,190);assert.equal(writes[1].payload[0].amount,canonicalPlan[0].amount,'Persist the authoritative server schedule');assert.notEqual(writes[1].payload[0].amount,plan[0].amount);assert.equal(writes[0].payload.commercial_plan,'flex');assert.deepEqual(writes[0].payload.plan_terms,{first_due:'2027-07-30',down_due:'2027-01-31',balloon_count:4});assert.ok(writes.some(row=>row.table==='crm_proposal_approvals'));
html=renderToStaticMarkup(React.createElement(ProposalModalV52,{...props,embedded:true}));assert.ok(!html.includes('role="dialog"'));assert.ok(!html.includes('modal-backdrop'));
console.log('General simulator: shared controls, percentage recalculation, SACOC, balloons, corporate persistence and embedded render passed');

// Selected modality and its own terms survive administrative persistence.
const configuredPolicy={...policy,parameters:{...policy.parameters,proposal_plans:{flex:{enabled:true},safra:{enabled:true},investidor:{enabled:true,down_payment_pct:.1,max_down_payment_installments:6,construction_pct:.2,max_construction_installments:24,allowed_terms:[120,180],interest_rate_tiers:[{max_installments:120,monthly_interest_rate:.005},{max_installments:180,monthly_interest_rate:.0075}],construction_balloon_count:4,construction_balloon_amount:9600,construction_balloon_frequency_months:6}}}};
const investorTerms={unitId:'unit',leadId:'',policyId:'policy',commercialPlan:'investidor',price:396000,down:39600,downCount:6,downFirstDue:'2027-01-31',months:180,balloons:38400,balloonCount:4,firstDue:'2029-01-31',method:'price',constructionCount:24,constructionFirstDue:'2027-01-31',constructionTotal:999999};
const investorPlan=buildProposalPlan({commercialPlan:'investidor',salePrice:396000,downPayment:39600,downCount:6,downDue:'2027-01-31',downRate:0,downFrequencyDays:30,months:180,monthlyRate:.0075,method:'price',firstDue:'2029-01-31',graceMonths:0,balloonTotal:38400,balloonCount:4,balloonFrequency:6,constructionTotal:79200,constructionCount:24,constructionFirstDue:'2027-01-31'});
canonicalPlan=investorPlan;writes.length=0;
await saveGeneralProposal(data,{...sales,policies:[configuredPolicy]},{...investorTerms,plan:investorPlan},form);
assert.equal(writes[0].payload.commercial_plan,'investidor');
assert.equal(writes[0].payload.monthly_interest_rate,.0075);
assert.equal(writes[0].payload.plan_terms.construction_count,24);
assert.equal(writes[0].payload.plan_terms.construction_first_due,'2027-01-31');
assert.equal(writes[0].payload.plan_terms.construction_total,undefined,'Construction total is derived by the server');
assert.equal(writes[1].payload.filter(row=>row.installment_type==='reforco').length,24);
assert.equal(writes[2].payload.snapshot.commercial_plan,'investidor');
const safraTerms={...investorTerms,commercialPlan:'safra',months:0,down:39600,downCount:1,balloons:356400,balloonCount:4,firstDue:'2028-01-31',firstBalloonDue:'2028-01-31',constructionCount:undefined,constructionFirstDue:undefined};
const safraPlan=[{installment_number:1,installment_type:'entrada',due_date:'2027-01-31',amount:39600},...Array.from({length:4},(_,i)=>({installment_number:i+2,installment_type:'balao',due_date:`${2028+i}-01-31`,amount:89100}))];
canonicalPlan=safraPlan;writes.length=0;
await saveGeneralProposal(data,{...sales,policies:[configuredPolicy]},{...safraTerms,plan:safraPlan},form);
assert.equal(writes[0].payload.commercial_plan,'safra');
assert.equal(writes[0].payload.plan_terms.first_due,null,'Annual Safra has no monthly due date');
assert.equal(writes[0].payload.plan_terms.first_balloon_due,'2028-01-31');
assert.equal(writes[0].payload.plan_terms.construction_count,undefined);
assert.equal(writes[0].payload.installments_count,0);
assert.equal(writes[0].payload.monthly_interest_rate,0);
assert.equal(writes[0].payload.grace_months,0);
assert.equal(writes[0].payload.indexer,'IPCA');
assert.equal(writes[0].payload.balloon_total,356400);
assert.equal(writes[1].payload.length,5);
assert.ok(writes[1].payload.every(row=>['entrada','balao'].includes(row.installment_type)));
assert.equal(writes[1].payload.reduce((sum,row)=>sum+row.amount,0),396000);
for(const invalid of [{months:12},{downCount:2},{balloonCount:5},{balloons:100000},{method:'sacoc'},{plan:[{installment_number:1,installment_type:'mensal',due_date:'2028-01-31',amount:396000}]}]){
  writes.length=0;
  await assert.rejects(()=>saveGeneralProposal(data,{...sales,policies:[configuredPolicy]},{...safraTerms,plan:safraPlan,...invalid},form));
  assert.equal(writes.length,0,'Invalid Safra terms must not reach persistence');
}
const paidAtEntry=[{installment_number:1,installment_type:'entrada',due_date:'2027-01-31',amount:396000}];
canonicalPlan=paidAtEntry;writes.length=0;
await saveGeneralProposal(data,{...sales,policies:[configuredPolicy]},{...safraTerms,down:396000,balloons:0,balloonCount:0,firstBalloonDue:undefined,plan:paidAtEntry},form);
assert.equal(writes[0].payload.installments_count,0);
assert.equal(writes[1].payload.length,1);
assert.equal(writes[0].payload.plan_terms.first_balloon_due,undefined);
console.log('Administrative plan identity, exact policy selection, annual Safra without monthly payments, construction phases and authoritative schedule persistence passed');

const {pricingV2Policy,pricingV2Input}=await import('./fixtures/proposal-pricing-v2.mjs');
const {quoteProposalPlan}=require('../src/lib/proposal-plans.ts');
for(const code of ['a_vista','safra','investidor','flex']){
 const quote=quoteProposalPlan({baseAmount:100000,commercialPlan:code,policy:pricingV2Policy,balloonCount:2,constructionCount:1});
 assert.ok(quote);
 const input=pricingV2Input(code,quote),schedule=buildProposalPlan(input);assert.ok(schedule.length);
 const terms={unitId:'unit',leadId:'',policyId:'policy',commercialPlan:code,commercialQuote:quote,price:quote.net_amount,down:input.downPayment,downCount:input.downCount,downFirstDue:input.downDue,months:input.months,balloons:input.balloonTotal,balloonCount:input.balloonCount,firstDue:input.firstDue,method:input.method,constructionCount:input.constructionCount,constructionFirstDue:input.constructionFirstDue,firstBalloonDue:input.firstBalloonDue,plan:schedule};
 canonicalPlan=schedule;writes.length=0;
 await saveGeneralProposal(data,{...sales,policies:[pricingV2Policy]},terms,form);
 assert.deepEqual(writes[0].payload.plan_terms.pricing,quote);
 assert.equal(writes[0].payload.sale_price,quote.net_amount,'Persist the net price, without applying the discount twice');
 assert.equal(writes[0].payload.indexer,code==='a_vista'?null:'IPCA');
 assert.equal(writes[0].payload.installments_count,input.months);
 assert.equal(writes[1].payload.length,schedule.length);
 if(code==='a_vista'){
  assert.equal(writes[0].payload.sale_price,82000);assert.equal(writes[0].payload.down_payment,82000);assert.equal(writes[0].payload.plan_terms.first_due,null);assert.equal(writes[1].payload.length,1);
 }
 if(code==='investidor'){
  assert.equal(writes[0].payload.sale_price,98000);assert.equal(writes[0].payload.down_payment,10000);assert.equal(quote.construction_net_amount,18000);assert.equal(writes[0].payload.monthly_interest_rate,.0085);
 }
 if(code==='flex')assert.ok(schedule.some(row=>row.installment_type==='balao'&&row.interest_amount>0));
 for(const invalid of [{commercialQuote:undefined},{price:quote.net_amount-1},...(code==='a_vista'?[{downCount:2},{plan:[...schedule,schedule[0]]}]:[]),...(code==='safra'?[{down:quote.net_amount,balloons:0,balloonCount:0}]:[])]){
  writes.length=0;await assert.rejects(()=>saveGeneralProposal(data,{...sales,policies:[pricingV2Policy]},{...terms,...invalid},form));assert.equal(writes.length,0);
 }
}
console.log('V2 administrative persistence: canonical quotes, net prices, upfront-only cash, Safra bounds, construction basis and 240-month Flex interest passed');
