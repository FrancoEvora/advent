import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProposalPlan, proposalFlexFirstDue, type ProposalPlanInput } from '../src/lib/proposal-plans.ts';

test('Flex starts after 30 elapsed days across month ends and leap years', () => {
  for (const [start, due] of [['2026-12-01', '2026-12-31'], ['2027-01-31', '2027-03-02'], ['2028-01-31', '2028-03-01'], ['2028-02-29', '2028-03-30']]) assert.equal(proposalFlexFirstDue(start), due);
  for (const invalid of [undefined, '', '2027-02-29']) assert.equal(proposalFlexFirstDue(invalid), '');
});
const input: ProposalPlanInput = { commercialPlan: 'flex', salePrice: 400000, downPayment: 40000, downCount: 6, downDue: '2026-12-31', downRate: 0, downFrequencyDays: 30, months: 240, monthlyRate: .006, method: 'price', firstDue: '2026-12-31', graceMonths: 0, balloonTotal: 80000, balloonCount: 4, balloonFrequency: 12, financingStartRule: 'proposal_plus_30_days', scheduleReferenceDate: '2026-12-01' };
test('all entry counts preserve financing dates and values for both amortization methods', () => {
  for (const method of ['price', 'sacoc'] as const) {
    const reference = buildProposalPlan({ ...input, method }).filter(row => row.installment_type !== 'entrada').map(row => ({ ...row, installment_number: 0 }));
    for (let downCount = 1; downCount <= 6; downCount++) {
      const rows = buildProposalPlan({ ...input, method, downCount, downDue: downCount === 1 ? '2026-12-01' : '2026-12-31' });
      assert.deepEqual(rows.filter(row => row.installment_type !== 'entrada').map(row => ({ ...row, installment_number: 0 })), reference);
      assert.equal(rows.find(row => row.installment_type === 'mensal')?.due_date, '2026-12-31');
      assert.equal(rows.find(row => row.installment_type === 'balao')?.due_date, '2027-11-30');
    }
  }
  assert.equal(buildProposalPlan({ ...input, downPayment: 0 }).filter(row => row.installment_type === 'entrada').length, 0);
});
test('postponement, missing reference and extra grace are rejected only for the new rule', () => {
  for (const changed of [{ firstDue: '2027-06-30' }, { firstDue: '2026-12-30' }, { scheduleReferenceDate: undefined }, { graceMonths: 1 }]) assert.deepEqual(buildProposalPlan({ ...input, ...changed }), []);
  assert.ok(buildProposalPlan({ ...input, financingStartRule: undefined, firstDue: '2027-06-30' }).length);
});
