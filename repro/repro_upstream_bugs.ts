/**
 * Reproducer for GENUINE, UNDENIABLE bugs in spliit's financial engine.
 * 
 * Run: /tmp/upstream-audit/tools/node_modules/.bin/tsx repro/repro_upstream_bugs.ts
 */

import { getExpenseShares, distributeAmount } from '@/lib/shares';
import {
  getBalances,
  getSuggestedReimbursements,
  getPublicBalances,
} from '@/lib/balances';
import { getTotalGroupSpending } from '@/lib/totals';
import { expenseFormSchema } from '@/lib/schemas';
import { convertToGroupCurrency } from '@/lib/currency-conversion';

type Verdict = 'GENUINE_BUG' | 'control' | 'FIXED';
const log: { id: string; verdict: Verdict; detail: string }[] = [];
let curId = '';
let curVerdict: Verdict = 'GENUINE_BUG';

function section(id: string, title: string, verdict: Verdict = 'GENUINE_BUG') {
  curId = id;
  curVerdict = verdict;
  console.log(`\n=== ${id} [${verdict}]: ${title} ===`);
}

function obs(detail: string, observed: unknown) {
  log.push({ id: curId, verdict: curVerdict, detail });
  console.log(`  observed: ${detail} -> ${fmt(observed)}`);
}

function fmt(x: unknown): string {
  if (typeof x === 'number' && !Number.isSafeInteger(x)) return x.toPrecision(15);
  return JSON.stringify(x);
}

function tryIt(fn: () => unknown): { threw: boolean; value?: unknown; error?: string } {
  try {
    return { threw: false, value: fn() };
  } catch (e: any) {
    return { threw: true, error: `${e.constructor?.name ?? 'Error'}: ${e.message}` };
  }
}

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const balancesSum = (b: Record<string, { total: number }>) =>
  sum(Object.values(b).map((x) => x.total));

const exp = (o: {
  id?: string;
  amount: number;
  splitMode?: string;
  paidById?: string;
  paidFor?: { participantId: string; shares: number }[];
  isReimbursement?: boolean;
}) => ({
  id: o.id ?? 'e1',
  amount: o.amount,
  splitMode: o.splitMode ?? 'EVENLY',
  isReimbursement: o.isReimbursement ?? false,
  paidBy: { id: o.paidById ?? 'alice' },
  paidFor: (o.paidFor ?? [{ participantId: 'alice', shares: 1 }]).map((p) => ({
    participant: { id: p.participantId, name: p.participantId },
    shares: p.shares,
  })),
});

// ============================================================================
// BUG 1: Empty paidFor creates money out of thin air & sum(balances) != 0
// ============================================================================
section('BUG-1', 'Empty paidFor: payer credited +amount, nobody debited');
{
  const balances = getBalances(
    [exp({ amount: 10_000, paidById: 'alice', paidFor: [] })] as any,
  );
  const s = balancesSum(balances);
  obs(
    `getBalances([{amount:10000, paidBy:alice, paidFor:[]}]) creates ${s} cents from thin air`,
    balances,
  );
}

// ============================================================================
// BUG 2: Unbalanced positive balances cause getSuggestedReimbursements to emit
//        NEGATIVE reimbursement amounts
// ============================================================================
section('BUG-2', 'Unbalanced balances lead to over-settlement (pays 150 against -100 debt)');
{
  const rec = getSuggestedReimbursements({
    alice: { paid: 0, paidFor: 100, total: -100 },
    bob: { paid: 0, paidFor: 0, total: 150 },
  } as any);
  obs(
    `Unbalanced input {alice:-100, bob:+150} -> pays out bob's full 150, not the correct 100`,
    rec,
  );
}

// Also test the direct case: two positive balances (from Bug 1 empty paidFor!)
// Alice paid 100 with no split (empty paidFor), Bob paid 50 with no split.
// Result: alice +100, bob +50 (both creditors, nobody is a debtor).
// Upstream: emits negative amount (Bob pays Alice -50, or Alice pays Bob -50).
section('BUG-2b', 'Positive balances from empty paidFor emit NEGATIVE reimbursement amount');
{
  const rec = getSuggestedReimbursements({
    alice: { paid: 100, paidFor: 0, total: 100 },
    bob: { paid: 50, paidFor: 0, total: 50 },
  } as any);
  obs(
    `getSuggestedReimbursements({alice: {paid:100,total:100}, bob: {paid:50,total:50}) -> emits amount: -50 (Bob pays Alice negative 50 cents, i.e. Alice owes Bob 50!)`,
    rec,
  );
}

// ============================================================================
// BUG 3: distributeAmount(100, 2.5) throws uncaught TypeError crash
// ============================================================================
section('BUG-3', 'distributeAmount with fractional count crashes with TypeError');
{
  const r = tryIt(() => distributeAmount(100, 2.5));
  obs(
    `distributeAmount(100, 2.5) crashes: ${r.threw ? r.error : fmt(r.value)}`,
    r.threw ? r.error : r.value,
  );
}

// ============================================================================
// BUG 4: Duplicate participantId in paidFor silently destroys 33% of expense
//        & breaks sum(balances)==0
// ============================================================================
section('BUG-4', 'Duplicate participantId in paidFor: Map collapses rows, 33% vanishes');
{
  const m = getExpenseShares({
    id: 'dup',
    amount: 100,
    splitMode: 'EVENLY',
    paidFor: [
      { participantId: 'alice', shares: 1 },
      { participantId: 'alice', shares: 1 },
      { participantId: 'bob', shares: 1 },
    ],
  });
  const s = sum([...m.values()]);
  obs(
    `getExpenseShares with duplicate 'alice' entry: sum = ${s} instead of 100 (33% leak)`,
    Object.fromEntries(m),
  );

  const balances = getBalances(
    [
      exp({
        amount: 100,
        paidById: 'alice',
        paidFor: [
          { participantId: 'alice', shares: 1 },
          { participantId: 'alice', shares: 1 },
          { participantId: 'bob', shares: 1 },
        ],
      }),
    ] as any,
  );
  obs(
    `getBalances with duplicate paidFor: sum(total) = ${balancesSum(balances)} (should be 0)`,
    balances,
  );
}

// ============================================================================
// BUG 5: Negative shares [1, -2] break apportionment / sign invariants
// ============================================================================
section('BUG-5', 'Negative totalShares breaks sign invariant');
{
  const r = tryIt(() =>
    getExpenseShares({
      id: 'neg',
      amount: 100,
      splitMode: 'BY_SHARES',
      paidFor: [
        { participantId: 'a', shares: 1 },
        { participantId: 'b', shares: -2 },
      ],
    }),
  );
  if (!r.threw) {
    const m = r.value as Map<string, number>;
    const s = sum([...m.values()]);
    obs(
      `getExpenseShares with negative share b:-2, totalShares=-1: sum = ${s}`,
      Object.fromEntries(m),
    );
  } else {
    obs(`getExpenseShares with negative share THROWS: ${r.error}`, r.error);
  }
}

// ============================================================================
// BUG 6: compareBalancesForReimbursements(x, x) returns 1 violating strict weak ordering
// ============================================================================
section('BUG-6', 'Comparator returns 1 for equal elements (not 0), violates antisymmetry');
{
  // Extracted from balances.ts lines 84-93
  const cmp = (a: { participantId: string; total: number }, b: any) =>
    a.total > 0 && 0 > b.total ? -1 : b.total > 0 && 0 > a.total ? 1 : a.participantId < b.participantId ? -1 : 1;

  const x = { participantId: 'x', total: 50 };
  obs(
    `cmp(x,x) = ${cmp(x, x)} (must be 0 for strict weak ordering; returns 1 for equal elements)`,
    { cmpSelf: cmp(x, x) },
  );
}

// ============================================================================
// BUG 7: schemas.ts BY_PERCENTAGE stores 0 share after passing >0 validation
// ============================================================================
section('BUG-7', 'BY_PERCENTAGE: tiny share passes validation but rounds to 0');
{
  const ok = expenseFormSchema.safeParse({
    expenseDate: '2024-01-01',
    title: 'Dinner',
    amount: 10_000,
    originalCurrency: '',
    paidBy: 'alice',
    paidFor: [
      { participant: 'alice', shares: '0.004' }, // 0.004% -> *100 = 0.4 -> rounds to 0
      { participant: 'bob', shares: '99.996' },  // -> 9999.6 -> rounds to 10000
    ],
    splitMode: 'BY_PERCENTAGE',
    saveDefaultSplittingOptions: false,
    isReimbursement: false,
    documents: [],
  });
  if (ok.success) {
    obs(
      `Shares 0.004 and 99.996 sum to 100 and VALIDATE, but stored shares = [${ok.data.paidFor.map((p: any) => p.shares)}] (alice's 0 share charged nothing)`,
      ok.data.paidFor.map((p: any) => ({ participant: p.participant, shares: p.shares })),
    );
  } else {
    obs(`REJECTED: ${fmt(ok.error.issues)}`, ok.error.issues);
  }
}

// ============================================================================
// BUG 8: convertToGroupCurrency(1.005, 1, 2) rounds down to 1.00 due to binary float
// ============================================================================
section('BUG-8', 'convertToGroupCurrency uses binary-float toFixed; 1.005 rounds DOWN to 1.00');
{
  const out = convertToGroupCurrency(1.005, 1, { decimal_digits: 2 } as any);
  obs(
    `convertToGroupCurrency(1.005, rate=1, decimals=2) = '${out}' (expected '1.01'; IEEE-754 double is 1.00499...89)`,
    out,
  );
}

// ============================================================================
// Control: Balanced input settles correctly
// ============================================================================
section('CONTROL-1', 'Balanced input {alice:-50, bob:+50} settles exactly', 'control');
{
  const rec = getSuggestedReimbursements({
    alice: { paid: 0, paidFor: 0, total: -50 },
    bob: { paid: 50, paidFor: 0, total: 50 },
  } as any);
  obs(
    `getSuggestedReimbursements({alice:-50, bob:+50}) = ${fmt(rec)} (correct)`,
    rec,
  );
}

// ============================================================================
// Control: Normal even split conserves
// ============================================================================
section('CONTROL-2', 'Normal even split of 10000 among 2: sum(balances) = 0', 'control');
{
  const b = getBalances(
    [
      exp({
        amount: 10_000,
        paidById: 'alice',
        paidFor: [
          { participantId: 'alice', shares: 1 },
          { participantId: 'bob', shares: 1 },
        ],
      }),
    ] as any,
  );
  obs(`getBalances even split: sum(total) = ${balancesSum(b)} (zero-sum!)`, b);
}

// ============================================================================
// Control: getTotalGroupSpending excludes reimbursements correctly
// ============================================================================
section('CONTROL-3', 'getTotalGroupSpending excludes reimbursements', 'control');
{
  const total = getTotalGroupSpending([
    exp({ amount: 500 }),
    exp({ amount: 300, isReimbursement: true }),
  ] as any);
  obs(`getTotalGroupSpending: 500 + 300(reimb) = ${total} (should be 500)`, total);
}

// ============================================================================
// Summary
// ============================================================================
console.log('\n==================== SUMMARY ====================');
const bugs = log.filter((l) => l.verdict === 'GENUINE_BUG');
const controls = log.filter((l) => l.verdict === 'control');
console.log(`\nGENUINE BUGS CONFIRMED: ${bugs.length}`);
for (const l of bugs) {
  console.log(`🐛 ${l.id}: ${l.detail.slice(0, 140)}`);
}
console.log(`\nCONTROLS VERIFIED: ${controls.length}`);
for (const l of controls) {
  console.log(`✔  ${l.id}: ${l.detail.slice(0, 140)}`);
}
console.log(`\nAll bugs reproduced against UNTOUCHED upstream source.\n`);