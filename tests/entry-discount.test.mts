import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProposalPlan, quoteProposalPlan, getProposalPlanPolicy, proposalPlanMinimumBalanceDate } from '../src/lib/proposal-plans.ts';
import { policyEntryRate } from '../src/lib/commercial-policy.ts';
const entry={entry_discount_max_pct:.1,entry_discount_max_installments:6};
const tiers=(terms:number[])=>terms.map(max_installments=>({max_installments,monthly_interest_rate:.006}));
const policy={monthly_interest_rate:.006,max_installments:240,min_down_payment_pct:0,max_down_payment_installments:6,down_payment_interest_rate:0,down_payment_frequency_days:30,balloon_frequency_months:12,balloon_limit_pct:.4,grace_months:0,parameters:{proposal_calculation_version:2,interest_rate_tiers:tiers([96,120,180,240]),down_payment_options:[{installments:6,monthly_interest_rate:0}],proposal_plans:{flex:{enabled:true,balloon_interest_mode:'compound_monthly',...entry},investidor:{enabled:true,down_payment_pct:.1,max_down_payment_installments:6,construction_pct:.2,max_construction_installments:24,construction_discount_max_pct:.1,allowed_terms:[120,180,240],interest_rate_tiers:tiers([120,180,240]),construction_balloon_count:4,construction_balloon_amount:9600,construction_balloon_frequency_months:6,...entry}}}};
const sum=(rows:{amount:number}[])=>Math.round(rows.reduce((s,r)=>s+r.amount,0)*100)/100;
test('both plans give the authorized entry discount at all six terms without increasing financed principal',()=>{
 for(const code of ['flex','investidor'] as const) for(let count=1;count<=6;count++){
  const q=quoteProposalPlan({baseAmount:400000,commercialPlan:code,policy,downPaymentPercent:10,downCount:count,constructionCount:24})!;
  assert.ok(q);assert.equal(q.entry_base_amount,40000);assert.equal(q.entry_discount_amount,[4000,3200,2400,1600,800,0][count-1]);
  assert.equal(q.entry_net_amount,[36000,36800,37600,38400,39200,40000][count-1]);
  assert.equal(q.net_amount,400000-q.entry_discount_amount!);
  const effective=getProposalPlanPolicy(policy,code)!;
  const rows=buildProposalPlan({commercialPlan:code,commercialQuote:q,salePrice:q.net_amount,downPayment:q.entry_net_amount!,downCount:count,downDue:'2096-01-31',downRate:policyEntryRate(effective,count),downFrequencyDays:30,months:240,monthlyRate:.006,method:'price',firstDue:proposalPlanMinimumBalanceDate('2096-01-31',count,30,code==='investidor'?'2096-01-31':undefined,code==='investidor'?24:0),graceMonths:0,balloonTotal:0,balloonCount:0,balloonFrequency:effective.balloon_frequency_months,constructionTotal:q.construction_net_amount,constructionCount:24,constructionFirstDue:'2096-01-31'});
  assert.ok(rows.length);assert.equal(sum(rows.filter(r=>r.installment_type==='entrada')),q.entry_net_amount);
  assert.equal(q.net_amount-q.entry_net_amount!-q.construction_net_amount,code==='flex'?360000:280000);
 }
});
test('constructor entry and works discounts add once on separate tranches',()=>{
 const q=quoteProposalPlan({baseAmount:400000,commercialPlan:'investidor',policy,downPaymentPercent:10,downCount:1,constructionCount:1})!;
 assert.equal(q.entry_discount_amount,4000);assert.equal(q.construction_discount_amount,8000);
 assert.equal(q.discount_amount,12000);assert.equal(q.net_amount,388000);
 assert.equal(q.net_amount-q.entry_net_amount!-q.construction_net_amount,280000);
});
test('zero entry has zero benefit, fractional percentages and cents round once',()=>{
 const q=quoteProposalPlan({baseAmount:100.05,commercialPlan:'flex',policy,downPaymentPercent:100,downCount:1})!;
 assert.equal(q.entry_discount_amount,10.01);assert.equal(q.entry_net_amount,90.04);
 for(let count=1;count<=6;count++){
  const zero=quoteProposalPlan({baseAmount:400000,commercialPlan:'flex',policy,downPaymentPercent:0,downCount:count})!;
  assert.equal(zero.entry_discount_amount,0);assert.equal(zero.net_amount,400000);
 }
 const fractional=quoteProposalPlan({baseAmount:400000,commercialPlan:'flex',policy,downPaymentPercent:7.77,downCount:1})!;
 assert.equal(fractional.entry_base_amount,31080);assert.equal(fractional.entry_discount_amount,3108);
});
test('missing or invalid entry choices cannot silently produce a discounted quote',()=>{
 for(const count of [undefined,0,7,1.5]) assert.equal(quoteProposalPlan({baseAmount:400000,commercialPlan:'flex',policy,downPaymentPercent:10,downCount:count}),undefined);
 assert.equal(quoteProposalPlan({baseAmount:400000,commercialPlan:'investidor',policy,downPaymentPercent:20,downCount:1,constructionCount:24}),undefined);
});
