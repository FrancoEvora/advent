// Synthetic policy forms: no database, customer records or external writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, Module } from 'node:module';
const require=createRequire(import.meta.url),ts=require('typescript'),React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const resolve=Module._resolveFilename;
Module._resolveFilename=function(name,...args){return resolve.call(this,name.startsWith('@/')?path.resolve('src',name.slice(2)):name,...args)};
const compile=(module,filename)=>module._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,filename);
require.extensions['.ts']=compile;require.extensions['.tsx']=compile;require.extensions['.css']=module=>{module.exports=new Proxy({},{get:(_,key)=>String(key)})};
const {ProposalPlanPolicyFields,readProposalPlanParameters}=require('../src/components/erp/crm-v5/sales/plan-policy-fields.tsx');
const {NegotiationView}=require('../src/components/erp/crm-v5/sales/negotiation-view.tsx');
const investor={enabled:true,down_payment_pct:.1,max_down_payment_installments:6,construction_pct:.2,max_construction_installments:24,allowed_terms:[120,180],interest_rate_tiers:[{max_installments:120,monthly_interest_rate:.005},{max_installments:180,monthly_interest_rate:.0075}],construction_balloon_count:4,construction_balloon_amount:9600,construction_balloon_frequency_months:6,custom_note:'Preserve'};
const policy={id:'policy',project_id:'project',name:'Política teste',active:true,min_down_payment_pct:0,max_installments:180,monthly_interest_rate:.006,indexer:'IPCA',grace_months:0,balloon_frequency_months:12,balloon_limit_pct:.4,allow_down_payment_installments:true,max_down_payment_installments:6,down_payment_frequency_days:30,down_payment_interest_rate:.0033,proposal_validity_days:5,max_discount_pct:.1,admin_approval_discount_pct:.05,parameters:{disclaimer:'Preserve existing text',interest_rate_tiers:[{max_installments:180,monthly_interest_rate:.006}],proposal_plans:{flex:{enabled:true},safra:{enabled:true},investidor:investor}}};
function form(){const f=new FormData();for(const code of ['flex','safra','investidor'])f.set(`plan_${code}_enabled`,'on');for(const [name,value] of Object.entries({down_pct:12,down_count:6,construction_pct:18,construction_count:24,rate_120:.55,rate_180:.8,balloon_count:4,balloon_amount:9600,balloon_frequency:6}))f.set(`plan_investidor_${name}`,String(value));return f;}
const original=JSON.stringify(policy);
const parameters=readProposalPlanParameters(policy,form());
assert.equal(JSON.stringify(policy),original,'Never mutate the loaded policy');
assert.equal(parameters.disclaimer,policy.parameters.disclaimer);
assert.deepEqual(parameters.interest_rate_tiers,policy.parameters.interest_rate_tiers);
assert.deepEqual(parameters.proposal_plans.investidor.allowed_terms,[120,180]);
assert.equal(parameters.proposal_plans.investidor.custom_note,'Preserve');
assert.equal(parameters.proposal_plans.investidor.down_payment_pct,.12);
assert.equal(parameters.proposal_plans.investidor.construction_pct,.18);
assert.equal(parameters.proposal_plans.investidor.interest_rate_tiers[0].monthly_interest_rate,.0055);
const legacy={...policy,parameters:{disclaimer:'Legacy'}};
assert.deepEqual(readProposalPlanParameters(legacy,form()),legacy.parameters,'Do not invent absent plans even if form names are forged');
const allOff=form();for(const code of ['flex','safra','investidor'])allOff.delete(`plan_${code}_enabled`);
assert.throws(()=>readProposalPlanParameters(policy,allOff),/pelo menos uma/);
const disabled=form();disabled.delete('plan_investidor_enabled');
assert.deepEqual(readProposalPlanParameters(policy,disabled).proposal_plans.investidor,{...investor,enabled:false},'Disabling preserves the existing terms');
for(const [field,value,expected] of [['construction_pct','90',/somar menos de 100/],['construction_count','12',/último balão/],['down_count','2.5',/Revise os limites/],['rate_180','11',/Revise os limites/],['balloon_amount','-1',/Revise os limites/]]){const invalid=form();invalid.set(`plan_investidor_${field}`,value);assert.throws(()=>readProposalPlanParameters(policy,invalid),expected);}
let html=renderToStaticMarkup(React.createElement(ProposalPlanPolicyFields,{policy}));
for(const label of ['Plano Flex','Plano Safra','Plano Investidor/Construtor','Entrada do plano (%)','Obras (%)','120x','180x','Valor de cada balão'])assert.ok(html.includes(label),label);
html=renderToStaticMarkup(React.createElement(ProposalPlanPolicyFields,{policy:legacy}));
assert.equal((html.match(/Não configurado nesta política/g)||[]).length,3);
assert.match(html,/<input(?=[^>]*name="plan_safra_enabled")(?=[^>]*disabled="")[^>]*>/);
// Open the policy editor through its existing state and preserve a legitimate 0% minimum.
const state=React.useState;let index=0;
React.useState=initial=>index++===1?[policy,()=>{}]:state(initial);
try{html=renderToStaticMarkup(React.createElement(NegotiationView,{data:{projects:[{id:'project',name:'Projeto'}],crmRecords:[],organization:{id:'org'},session:{user:{id:'user'}}},sales:{policies:[policy],units:[]},reload:async()=>{}}));}finally{React.useState=state;}
assert.match(html,/<input[^>]*name="min_down"[^>]*value="0"/);
assert.ok(html.includes('Modalidades de proposta'));
assert.ok(html.includes('até 4 balões anuais, sem juros e sem parcelas mensais'));
assert.ok(html.includes('correção monetária pelo índice vigente permanece aplicável'));
assert.ok(!html.includes('Flex e Safra seguem a entrada, os juros'));
console.log('Policy plan fields: preservation, activation bounds, investment validation, absent configurations, and 0% entry render passed');

const {pricingV2Policy}=await import('./fixtures/proposal-pricing-v2.mjs');
function modernForm(){
 const f=new FormData();for(const code of ['flex','safra','investidor','a_vista'])f.set(`plan_${code}_enabled`,'on');
 for(const tier of pricingV2Policy.parameters.interest_rate_tiers)f.set(`plan_flex_rate_${tier.max_installments}`,String(tier.monthly_interest_rate*100));
 for(const [name,value] of Object.entries({down_pct:10,down_count:6,construction_pct:20,construction_count:24,rate_120:.5,rate_180:.75,rate_240:.85,balloon_count:4,balloon_amount:9600,balloon_frequency:6,construction_discount_max_pct:10}))f.set(`plan_investidor_${name}`,String(value));
 f.set('plan_a_vista_discount_pct','18');f.set('plan_safra_max_discount_pct','10');f.set('plan_safra_max_balloon_count','4');return f;
}
const modern=readProposalPlanParameters(pricingV2Policy,modernForm());
assert.deepEqual(modern,pricingV2Policy.parameters,'Saving unchanged v2 terms preserves every configuration');
const edited=modernForm();edited.set('plan_a_vista_discount_pct','17');edited.set('plan_flex_rate_240','.9');edited.set('plan_investidor_rate_240','.9');edited.set('plan_safra_max_discount_pct','9');edited.set('plan_investidor_construction_discount_max_pct','8');
const editedParams=readProposalPlanParameters(pricingV2Policy,edited);
assert.equal(editedParams.proposal_plans.a_vista.discount_pct,.17);
assert.equal(editedParams.proposal_plans.safra.max_discount_pct,.09);
assert.equal(editedParams.proposal_plans.investidor.construction_discount_max_pct,.08);
assert.ok(Math.abs(editedParams.interest_rate_tiers.at(-1).monthly_interest_rate-.009)<1e-12);
assert.deepEqual(editedParams.proposal_plans.investidor.allowed_terms,[120,180,240]);
assert.equal(editedParams.retained_custom_field,'Preservar');
for(const [name,value] of [['plan_a_vista_discount_pct','100'],['plan_safra_max_balloon_count','5'],['plan_safra_max_balloon_count','2.5'],['plan_investidor_construction_discount_max_pct','-1'],['plan_flex_rate_240','11']]){
 const invalid=modernForm();invalid.set(name,value);assert.throws(()=>readProposalPlanParameters(pricingV2Policy,invalid));
}
html=renderToStaticMarkup(React.createElement(ProposalPlanPolicyFields,{policy:pricingV2Policy}));
for(const label of ['Pagamento à vista','Desconto à vista (%)','Desconto com 1 balão (%)','240x','Desconto das obras em 1 parcela (%)','mesma taxa mensal','sem correção monetária'])assert.ok(html.includes(label),label);
assert.equal((html.match(/Não configurado nesta política/g)||[]).length,0);
console.log('V2 policy editor: cash/Safra/construction discounts, 240-month rates, preserved custom fields and invalid bounds passed');
