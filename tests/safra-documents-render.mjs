// Synthetic consumers of saved Safra proposals; no external writes or deliveries.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire,Module} from 'node:module';
const require=createRequire(import.meta.url),ts=require('typescript'),React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const resolve=Module._resolveFilename;
Module._resolveFilename=function(name,...args){return resolve.call(this,name.startsWith('@/')?path.resolve('src',name.slice(2)):name,...args)};
const compile=(module,filename)=>module._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,filename);
require.extensions['.ts']=compile;require.extensions['.tsx']=compile;require.extensions['.css']=module=>{module.exports=new Proxy({},{get:(_,key)=>String(key)})};
const writes=[];const client={from(table){return{upsert:async payload=>{writes.push({table,payload});return{error:null}}}}};
const load=Module._load;
Module._load=function(name,...args){if(name==='next/navigation')return{useParams:()=>({token:'synthetic-token'})};if(name==='@/lib/supabase')return{getSupabase:()=>client};return load.call(this,name,...args)};
const PublicProposal=require('../src/app/proposta/[token]/page.tsx').default;
const PublicContract=require('../src/app/contrato/[token]/page.tsx').default;
const {ProposalsViewV56}=require('../src/components/erp/crm-v5/sales/proposals-view-v56.tsx');
const {ContractsViewV65}=require('../src/components/erp/crm-v5/sales/contracts-view-v65.tsx');
const {proposalSnapshot}=require('../src/components/erp/crm-v5/sales/utils.ts');
const {createContractShare}=require('../src/components/erp/crm-v5/sales/contract-share.ts');
const {isAnnualSafraProposal,proposalPaymentTermLabel,proposalPaymentMethodLabel}=require('../src/lib/proposal-payment-label.ts');
const proposal={id:'proposal',project_id:'project',unit_id:'unit',proposal_number:'TEST-1',number:'TEST-1',public_token:'proposal-token',customer_name:'Cliente de teste',customer_profile:{},status:'aprovada',approval_status:'aprovada',list_price:100000,discount_amount:0,sale_price:100000,down_payment:10000,down_payment_installments_count:1,financed_amount:0,installments_count:0,monthly_interest_rate:0,indexer:'IPCA',commercial_plan:'safra',amortization_method:'price',balloon_total:90000,plan_terms:{balloon_count:4,first_balloon_due:'2028-01-15'}};
const paymentPlan=[{installment_number:1,installment_type:'entrada',due_date:'2027-01-15',amount:10000},...Array.from({length:4},(_,i)=>({installment_number:i+2,installment_type:'balao',due_date:`${2028+i}-01-15`,amount:22500}))];
const installments=paymentPlan.map(row=>({...row,proposal_id:'proposal',number:row.installment_number,type:row.installment_type}));
const unit={id:'unit',unit_code:'TEST-A01',code:'TEST-A01',block_code:'A',block:'A',lot_number:'01',lot:'01',area:300};
const project={id:'project',name:'Projeto de teste',city:'Cidade',state:'MG'};
const contract={id:'contract',proposal_id:'proposal',unit_id:'unit',project_id:'project',contract_number:'TEST-C1',number:'TEST-C1',public_token:'contract-token',template_key:'base',status:'gerado'};
const data={projects:[project],organization:{id:'org',name:'Empresa de teste'},session:{user:{id:'user'}},membership:{role:'admin'}};
const sales={units:[unit],proposals:[proposal],contracts:[contract],installments,templates:[{template_key:'base',title:'Contrato de teste',body:'Condições acordadas.',clauses:[]}],signatureEvents:[]};
const snapshot={proposal,unit,project,contract,installments,template:sales.templates[0]};
function publicRender(Component,saved){const original=React.useState;let index=0;React.useState=initial=>index++===0?[saved,()=>{}]:original(initial);try{return renderToStaticMarkup(React.createElement(Component))}finally{React.useState=original}}
for(const Component of [PublicProposal,PublicContract]){
  const html=publicRender(Component,snapshot);
  assert.ok(html.includes('4 balões anuais'));
  assert.ok(html.includes('90.000,00'));
  assert.ok(html.includes('Sem juros'));
  assert.ok(html.includes('correção monetária')||html.includes('Correção monetária'));
  assert.ok(html.includes('IPCA'));
  assert.ok(!/0 meses|Price|SACOC|Juros mensais|Prazo mensal/.test(html));
  const legacyHtml=publicRender(Component,{...snapshot,proposal:{...proposal,installments_count:120,monthly_interest_rate:.006}});
  assert.ok(legacyHtml.includes('120 meses'),'Historical Safra monthly terms stay visible');
  assert.ok(legacyHtml.includes('0.600%'));
  const paid=publicRender(Component,{...snapshot,proposal:{...proposal,down_payment:100000,balloon_total:0,plan_terms:{balloon_count:0}},installments:[{...installments[0],amount:100000}]});
  assert.ok(paid.includes('Pagamento na entrada'));
  assert.ok(!/0 meses|Price/.test(paid));
}
for(const Component of [ProposalsViewV56,ContractsViewV65]){
 const html=renderToStaticMarkup(React.createElement(Component,{data,sales,reload:async()=>{}}));
 assert.ok(html.includes('4 balões anuais'));
 assert.ok(!/0 meses|Price|SACOC/.test(html));
}
// Exercise the existing print buttons and inspect their complete HTML documents.
let printed='';global.location={origin:'https://example.test'};global.window={open:()=>({document:{write:html=>{printed=html},close(){}}})};
function findButton(node,label){if(!node)return null;if(Array.isArray(node)){for(const child of node){const found=findButton(child,label);if(found)return found}return null}if(typeof node!=='object')return null;if(node.type==='button'&&node.props.children===label)return node;return findButton(node.props?.children,label)}
for(const [Component,label] of [[ProposalsViewV56,'Gerar PDF'],[ContractsViewV65,'Gerar contrato / PDF']]){
 const useState=React.useState,useEffect=React.useEffect;
 React.useState=initial=>[typeof initial==='function'?initial():initial,()=>{}];React.useEffect=()=>{};
 let tree;try{tree=Component({data,sales,reload:async()=>{}})}finally{React.useState=useState;React.useEffect=useEffect}
 const button=findButton(tree,label);assert.ok(button,label);button.props.onClick();
 assert.ok(printed.includes('4 balões anuais'));
 assert.ok(printed.includes('sem juros')||printed.includes('Sem juros'));
 assert.ok(printed.includes('IPCA'));
 assert.ok(!/0 meses|Price|SACOC/.test(printed));
}
const saved=proposalSnapshot(proposal,unit,project,data.organization,installments);
assert.equal(saved.proposal.balloon_total,90000);
assert.equal(saved.proposal.installments_count,0);
assert.equal(saved.proposal.plan_terms.balloon_count,4);
await createContractShare(data,sales,contract);
assert.equal(writes[0].payload.snapshot.proposal.balloon_total,90000);
assert.equal(writes[0].payload.snapshot.proposal.installments_count,0);
assert.ok(isAnnualSafraProposal(proposal));
assert.equal(proposalPaymentMethodLabel(proposal),'Entrada e balões sem juros');
assert.equal(proposalPaymentTermLabel({...proposal,plan_terms:{balloon_count:0}}),'Pagamento na entrada');
assert.ok(!isAnnualSafraProposal({...proposal,installments_count:120,monthly_interest_rate:.006}));
console.log('Safra saved consumers: annual summaries, public proposals/contracts, print views, snapshots, full-entry and historical monthly terms passed');
